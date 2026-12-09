import { readdirSync, lstatSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Database } from 'bun:sqlite';
import type { Catalog } from '$lib/server/contracts/catalog';
import type { DriverRegistry } from '$lib/server/drivers/registry';
import type { CreateShardFormInput } from '$lib/server/use-cases/shards/create-shard';
import type { ImportSession, ImportSessionState, ImportSourceMode } from '$lib/server/core/import';
import { WorldweaverError } from '$lib/server/core/errors';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { stageImportArchive, IMPORT_STAGING_LIMITS } from '$lib/server/adapters/import/staging';
import { IMPORT_PREFLIGHT_LIMITS } from '$lib/server/adapters/import/preflight';
import {
	cancelImportSession as cancelStoredImport,
	deleteImportSession as deleteStoredImport,
	createImportSession as createStoredImport,
	finalizeImportSession as finalizeStoredImport,
	expireImportSession as expireStoredImport,
	getImportSession,
	listImportSessions,
	linkImportCreateOperation,
	markImportTargetCreateFailed,
	reserveImport,
	releaseImportReservation,
	selectImportRoot as selectStoredImportRoot,
	updateImportSessionReview
} from '$lib/server/adapters/persistence/import-store';
import { createShardUseCase } from '$lib/server/use-cases/shards/create-shard';
import { validateImportCompatibility } from './compatibility';

const SOURCE_SUFFIXES = ['.tar.zst', '.tar', '.zip'] as const;
const EXPIRY_MS = 24 * 60 * 60 * 1000;
const RESERVATION_MARGIN = IMPORT_STAGING_LIMITS.reservationMarginBytes;

export function reservationBytes(archiveSize: number): number {
	return archiveSize + Math.min(IMPORT_PREFLIGHT_LIMITS.maxExpandedBytes, archiveSize * IMPORT_PREFLIGHT_LIMITS.maxCompressionRatio) + RESERVATION_MARGIN;
}

export interface ImportSource {
	name: string;
	size: number;
	modifiedAt: string;
}

export interface SameHostImportOptions {
	db: Database;
	root?: string;
	ownerId: number;
	actorId?: string | null;
	sourceName: string;
	sourceStopped: boolean;
	expectedSize?: number;
	expectedDigest?: string;
}

export interface ImportSessionAccessOptions {
	db: Database;
	id: string;
	ownerId: number;
}

export interface ImportReviewOptions extends ImportSessionAccessOptions {
	registry: DriverRegistry;
	reviewedTarget: unknown;
}

export interface ImportAttachOptions extends ImportSessionAccessOptions {
	registry: DriverRegistry;
	catalog?: Catalog;
	root?: string;
	sourceStopped: boolean;
	includePaths: unknown;
	includeConfirmed: boolean;
	startChoice: unknown;
	confirm: boolean;
}

export interface SelectImportRootOptions extends ImportSessionAccessOptions {
	candidateId: unknown;
	expectedRevision: unknown;
	stagedDigest: unknown;
	/** Capability tokens can transfer bytes/status only, never choose a root. */
	capabilitySessionId?: string | null;
}

function validation(message: string): never {
	throw new WorldweaverError('VALIDATION_FAILED', message);
}

function sourcePath(root: string, name: string): string {
	if (typeof name !== 'string' || !name || name !== name.trim() || name.includes('\0') || name.includes('/') || name.includes('\\') || name === '.' || name === '..' || !SOURCE_SUFFIXES.some((suffix) => name.endsWith(suffix))) {
		throw new WorldweaverError('IMPORT_ARCHIVE_PATH_FORBIDDEN', 'Import source name is invalid');
	}
	const importsRoot = resolve(root, 'imports');
	const path = resolve(importsRoot, name);
	if (path === importsRoot || !path.startsWith(`${importsRoot}/`)) {
		throw new WorldweaverError('IMPORT_ARCHIVE_PATH_FORBIDDEN', 'Import source is outside the intake directory');
	}
	return path;
}

/** Enumerate names only; callers never receive an arbitrary host path. */
export function listImportSources(root = resolveRoot()): ImportSource[] {
	const importsRoot = resolve(root, 'imports');
	let entries;
	try { entries = readdirSync(importsRoot, { withFileTypes: true }); } catch { return []; }
	return entries
		.filter((entry) => entry.isFile() && !entry.isSymbolicLink() && SOURCE_SUFFIXES.some((suffix) => entry.name.endsWith(suffix)))
		.map((entry) => {
			try {
				const stat = lstatSync(join(importsRoot, entry.name));
				if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) return null;
				return { name: entry.name, size: stat.size, modifiedAt: new Date(stat.mtimeMs).toISOString() };
			} catch { return null; }
		})
		.filter((entry): entry is ImportSource => entry !== null)
		.sort((a, b) => a.name.localeCompare(b.name));
}

export const listSameHostImportSources = listImportSources;
export const listImportArchives = listImportSources;

function assertOwner(db: Database, id: string, ownerId: number): ImportSession {
	const session = getImportSession(db, id, ownerId);
	if (!session) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
	return session;
}

function updateSourceAcknowledgement(db: Database, id: string, sourceStopped: boolean): void {
	db.run('UPDATE import_sessions SET recovery_metadata_json = ?, updated_at = ? WHERE id = ?', [JSON.stringify({ sourceStopped }), new Date().toISOString(), id]);
}

function sessionDirectory(root: string, id: string): string {
	return join(resolve(root, 'tmp'), 'imports', id);
}

/**
 * Copy one service-owned intake archive into private staging and immediately
 * enqueue the bounded verification operation. Transfer itself owns no worker
 * slot.
 */
export async function createSameHostImportSession(options: SameHostImportOptions): Promise<ImportSession> {
	if (options.sourceStopped !== true) validation('The source server must be stopped before import');
	const root = resolveRoot(options.root);
	const path = sourcePath(root, options.sourceName);
	let stat;
	try { stat = lstatSync(path); } catch { throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import source not found'); }
	if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) throw new WorldweaverError('IMPORT_STAGING_FAILED', 'Import source must be a regular file');
	if (options.expectedSize !== undefined && options.expectedSize !== stat.size) validation('Import source size does not match the declaration');
	if (stat.size > IMPORT_STAGING_LIMITS.maxArchiveBytes) throw new WorldweaverError('IMPORT_LIMIT_EXCEEDED', 'Import archive is too large');

	const id = crypto.randomUUID();
	const reservationId = crypto.randomUUID();
	const stagingPath = join(sessionDirectory(root, id), 'archive.tar.zst');
	const session = createStoredImport(options.db, {
		id,
		ownerId: options.ownerId,
		actorId: options.actorId,
		sourceMode: 'same_host',
		stagingPath,
		expectedSize: stat.size,
		expectedDigest: options.expectedDigest ?? null,
		expiresAt: new Date(Date.now() + EXPIRY_MS).toISOString(),
		reservationId
	});
	try {
		// One global reservation; the preflight operation may account for the
		// expanded/rollback ceiling before mutation.
		const reservedBytes = reservationBytes(stat.size);
		reserveImport(options.db, reservationId, id, reservedBytes);
		const staged = await stageImportArchive({
			root,
			sourcePath: path,
			sessionId: id,
			expectedSize: stat.size,
			expectedDigest: options.expectedDigest,
			reservedBytes
		});
		options.db.run("UPDATE import_sessions SET expected_size = ?, expected_digest = ?, received_offset = ?, state = 'transferring', recovery_metadata_json = ?, updated_at = ? WHERE id = ?", [staged.size, staged.digest, staged.size, JSON.stringify({ sourceStopped: true }), new Date().toISOString(), id]);
		return finalizeStagedImport({ db: options.db, id, ownerId: options.ownerId });
	} catch (error) {
		try { releaseImportReservation(options.db, reservationId); } catch { /* best effort */ }
		try { rmSync(sessionDirectory(root, id), { recursive: true, force: true }); } catch { /* best effort */ }
		try { options.db.run('DELETE FROM import_sessions WHERE id = ?', [id]); } catch { /* best effort */ }
		throw error;
	}
}

export const createImportSessionUseCase = createSameHostImportSession;
export const createSameHostSession = createSameHostImportSession;

export function finalizeStagedImport(options: ImportSessionAccessOptions): ImportSession {
	const session = assertOwner(options.db, options.id, options.ownerId);
	if (!session.sourceStopped) throw new WorldweaverError('VALIDATION_FAILED', 'The source-stopped acknowledgement is required');
	if (session.expectedSize === null || session.expectedDigest === null) throw new WorldweaverError('VALIDATION_FAILED', 'Staged import identity is incomplete');
	return finalizeStoredImport(options.db, options.id, crypto.randomUUID());
}

export const finalizeImportTransfer = finalizeStagedImport;

export function getImportSessionForOwner(options: ImportSessionAccessOptions): ImportSession {
	return assertOwner(options.db, options.id, options.ownerId);
}

const SAFE_IMPORT_ERROR_MESSAGES: Record<string, string> = {
	IMPORT_ARCHIVE_INVALID: 'Import archive failed preflight',
	IMPORT_ARCHIVE_PATH_FORBIDDEN: 'Import archive contains forbidden content',
	IMPORT_CHECKSUM_MISMATCH: 'Import archive verification failed',
	IMPORT_DISK_SPACE: 'Insufficient disk space for import',
	IMPORT_RESERVATION_CONFLICT: 'Import disk reservation is insufficient',
	IMPORT_STAGING_FAILED: 'Staged import is unavailable',
	IMPORT_ROOT_NOT_FOUND: 'No supported world folder was found'
};

function boundedPath(value: unknown): string | undefined {
	if (typeof value !== 'string' || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value) || value.includes('\\') || value.startsWith('/') || (value !== '' && value.split('/').some((part) => part === '' || part === '.' || part === '..'))) return undefined;
	return value;
}

function serializeCandidate(value: unknown): Record<string, unknown> | null {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
	const candidate = value as Record<string, unknown>;
	if (typeof candidate.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(candidate.id)) return null;
	const result: Record<string, unknown> = { id: candidate.id };
	for (const key of ['rootPath', 'worldsPath'] as const) {
		const path = boundedPath(candidate[key]);
		if (path !== undefined) result[key] = path;
	}
	if (Array.isArray(candidate.evidence)) result.evidence = candidate.evidence.filter((item): item is string => item === 'server.properties' || item === 'launcher' || item === 'manual').slice(0, 3);
	if (Array.isArray(candidate.worldRoots)) result.worldRoots = candidate.worldRoots.filter((item): item is string => typeof item === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(item)).slice(0, 3);
	const layout = candidate.layout;
	if (typeof layout === 'object' && layout !== null && !Array.isArray(layout)) result.layout = serializeLayout(layout as Record<string, unknown>);
	return result;
}

function serializeLayout(value: Record<string, unknown>): Record<string, unknown> {
	const result: Record<string, unknown> = {};
	for (const key of ['kind', 'mode', 'source'] as const) if (value[key] === 'data' || value[key] === 'worlds' || value[key] === 'direct' || value[key] === 'named' || value[key] === 'container' || value[key] === 'root') result[key] = value[key];
	for (const key of ['rootPath', 'worldsPath', 'runtimeRootPath'] as const) {
		const path = boundedPath(value[key]);
		if (path !== undefined) result[key] = path;
	}
	if (typeof value.candidateId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value.candidateId)) result.candidateId = value.candidateId;
	if (typeof value.digest === 'string' && /^[0-9a-f]{64}$/.test(value.digest)) result.digest = value.digest;
	return result;
}

function serializeInventory(value: Record<string, unknown> | null): Record<string, unknown> | null {
	if (!value) return null;
	const result: Record<string, unknown> = {};
	for (const key of ['schemaVersion', 'entriesScanned', 'totalBytes'] as const) if (Number.isSafeInteger(value[key]) && (value[key] as number) >= 0) result[key] = value[key];
	if (value.bounded === true) result.bounded = true;
	if (Array.isArray(value.includedPaths)) result.includedPaths = value.includedPaths.filter((item): item is string => typeof item === 'string' && boundedPath(item) !== undefined).slice(0, 10_000);
	if (Array.isArray(value.worldRoots)) result.worldRoots = value.worldRoots.filter((item): item is string => typeof item === 'string' && boundedPath(item) !== undefined).slice(0, 64);
	if (Array.isArray(value.optionalPaths)) result.optionalPaths = value.optionalPaths.filter((item): item is string => typeof item === 'string' && boundedPath(item) !== undefined).slice(0, 256);
	if (Array.isArray(value.warnings)) result.warnings = value.warnings.filter((item): item is string => typeof item === 'string' && item.length <= 256).slice(0, 64);
	if (typeof value.runtimeHints === 'object' && value.runtimeHints !== null && !Array.isArray(value.runtimeHints)) {
		const hints = value.runtimeHints as Record<string, unknown>;
		const runtimeHints: Record<string, unknown> = { conflicts: [], ...(hints.runtimeAvailable === true ? { runtimeAvailable: true } : {}) };
		for (const key of ['driver', 'minecraftVersion', 'loaderVersion', 'customServer'] as const) {
			const hint = hints[key];
			if (typeof hint !== 'object' || hint === null || Array.isArray(hint)) continue;
			const item = hint as Record<string, unknown>;
			if (typeof item.value !== 'string' || item.confidence !== 'high') continue;
			runtimeHints[key] = { value: item.value.slice(0, key === 'customServer' ? 256 : 64), confidence: 'high', evidence: Array.isArray(item.evidence) ? item.evidence.filter((e): e is string => typeof e === 'string' && e.length <= 256).slice(0, 8) : [] };
		}
		if (Array.isArray(hints.conflicts)) runtimeHints.conflicts = hints.conflicts.filter((conflict): conflict is Record<string, unknown> => typeof conflict === 'object' && conflict !== null && !Array.isArray(conflict)).slice(0, 4).map((conflict) => ({ field: conflict.field === 'driver' || conflict.field === 'minecraftVersion' ? conflict.field : 'driver', values: Array.isArray(conflict.values) ? conflict.values.filter((item): item is string => typeof item === 'string').slice(0, 8) : [], evidence: Array.isArray(conflict.evidence) ? conflict.evidence.filter((item): item is string => typeof item === 'string').slice(0, 16) : [] }));
		result.runtimeHints = runtimeHints;
	}
	if (typeof value.suggestions === 'object' && value.suggestions !== null && !Array.isArray(value.suggestions)) {
		const suggestions: Record<string, unknown> = {};
		for (const key of ['displayName', 'slug', 'driver', 'minecraftVersion', 'loaderVersion', 'customServer', 'modpackProjectId', 'modpackVersionId', 'loader', 'javaVersion', 'memoryMb', 'port']) {
			const suggestion = (value.suggestions as Record<string, unknown>)[key];
			if (typeof suggestion !== 'object' || suggestion === null || Array.isArray(suggestion)) continue;
			const item = suggestion as Record<string, unknown>;
			if (item.verified !== false || (typeof item.value !== 'string' && typeof item.value !== 'number') || (item.source !== 'source-metadata' && item.source !== 'archive-layout')) continue;
			suggestions[key] = { value: typeof item.value === 'string' ? item.value.slice(0, 256) : item.value, verified: false, source: item.source };
		}
		result.suggestions = suggestions;
	}
	if (typeof value.dimensions === 'object' && value.dimensions !== null && !Array.isArray(value.dimensions)) {
		const dimensions = value.dimensions as Record<string, unknown>;
		result.dimensions = { overworld: dimensions.overworld === true, nether: dimensions.nether === true, theEnd: dimensions.theEnd === true };
	}
	return result;
}

/** Shared allowlist for owner detail/list responses and transfer status. */
export interface ImportSessionDto {
	id: string;
	sourceMode: ImportSourceMode;
	sourceStopped: boolean;
	targetShardId: string | null;
	expectedSize: number | null;
	expectedDigest: string | null;
	receivedOffset: number;
	expiresAt: string;
	expiry: string;
	verifyOperationId: string | null;
	createOperationId: string | null;
	applyOperationId: string | null;
	state: ImportSessionState;
	revision: number;
	createdAt: string;
	updatedAt: string;
	detectedInventory?: Record<string, unknown> | null;
	rootDetection?: Record<string, unknown> | null;
	selectedLayout?: Record<string, unknown> | null;
	verificationError?: Record<string, unknown> | null;
	reviewedTargetValues?: Record<string, unknown> | null;
	autoApplyAfterCreate?: boolean;
	startChoice?: 'start' | 'stopped' | null;
	readinessFailed: boolean;
}

export function serializeImportSession(session: ImportSession, audience: 'owner' | 'capability' = 'owner'): ImportSessionDto {
	const result: ImportSessionDto = {
		id: session.id, sourceMode: session.sourceMode, sourceStopped: session.sourceStopped === true,
		targetShardId: session.targetShardId, expectedSize: session.expectedSize,
		expectedDigest: typeof session.expectedDigest === 'string' && /^[0-9a-f]{64}$/.test(session.expectedDigest) ? session.expectedDigest : null,
		receivedOffset: session.receivedOffset, expiresAt: session.expiresAt, expiry: session.expiry,
		verifyOperationId: session.verifyOperationId, createOperationId: session.createOperationId, applyOperationId: session.applyOperationId,
		state: session.state, revision: session.revision, createdAt: session.createdAt, updatedAt: session.updatedAt,
		readinessFailed: session.recoveryMetadata?.readinessFailed === true
	};
	if (audience === 'capability') return result;
	result.detectedInventory = serializeInventory(session.detectedInventory);
	result.rootDetection = session.rootDetection && typeof session.rootDetection === 'object' ? {
		status: session.rootDetection.status === 'selection_required' || session.rootDetection.status === 'ready' ? session.rootDetection.status : undefined,
		method: session.rootDetection.method === 'manual' || session.rootDetection.method === 'automatic' || session.rootDetection.method === 'selected' ? session.rootDetection.method : undefined,
		digest: typeof session.rootDetection.digest === 'string' && /^[0-9a-f]{64}$/.test(session.rootDetection.digest) ? session.rootDetection.digest : undefined,
		selectedId: typeof session.rootDetection.selectedId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(session.rootDetection.selectedId) ? session.rootDetection.selectedId : undefined,
		candidates: Array.isArray(session.rootDetection.candidates) ? session.rootDetection.candidates.map(serializeCandidate).filter((item): item is Record<string, unknown> => item !== null).slice(0, 64) : []
	} : null;
	result.selectedLayout = session.selectedLayout && typeof session.selectedLayout === 'object' ? serializeLayout(session.selectedLayout) : null;
	const failure = session.verificationError;
	result.verificationError = failure && typeof failure.code === 'string' && SAFE_IMPORT_ERROR_MESSAGES[failure.code] ? { code: failure.code, message: SAFE_IMPORT_ERROR_MESSAGES[failure.code] } : null;
	result.reviewedTargetValues = session.reviewedTargetValues ? {
		displayName: typeof session.reviewedTargetValues.displayName === 'string' ? session.reviewedTargetValues.displayName.slice(0, 256) : undefined,
		slug: typeof session.reviewedTargetValues.slug === 'string' ? session.reviewedTargetValues.slug.slice(0, 128) : undefined,
		driver: typeof session.reviewedTargetValues.driver === 'string' ? session.reviewedTargetValues.driver.slice(0, 128) : undefined,
		minecraftVersion: typeof session.reviewedTargetValues.minecraftVersion === 'string' ? session.reviewedTargetValues.minecraftVersion.slice(0, 64) : undefined,
		loaderVersion: typeof session.reviewedTargetValues.loaderVersion === 'string' ? session.reviewedTargetValues.loaderVersion.slice(0, 64) : undefined,
		customServer: typeof session.reviewedTargetValues.customServer === 'string' ? session.reviewedTargetValues.customServer.slice(0, 256) : undefined,
		javaVersion: typeof session.reviewedTargetValues.javaVersion === 'string' ? session.reviewedTargetValues.javaVersion.slice(0, 64) : undefined,
		...(session.reviewedTargetValues.preserveRuntime === true ? { preserveRuntime: true } : {})
	} : null;
	result.autoApplyAfterCreate = session.autoApplyAfterCreate;
	result.startChoice = session.startChoice;
	return result;
}

export function selectImportRoot(options: SelectImportRootOptions): ImportSession {
	if (options.capabilitySessionId !== undefined && options.capabilitySessionId !== null) {
		throw new WorldweaverError('IMPORT_CAPABILITY_INVALID', 'Capability tokens cannot select an import root');
	}
	if (typeof options.candidateId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(options.candidateId)) validation('Import root candidate ID is invalid');
	if (typeof options.expectedRevision !== 'number' || !Number.isSafeInteger(options.expectedRevision) || options.expectedRevision < 0) validation('Import selection revision is invalid');
	if (typeof options.stagedDigest !== 'string' || !/^[0-9a-f]{64}$/.test(options.stagedDigest)) validation('Import archive checksum is invalid');
	assertOwner(options.db, options.id, options.ownerId);
	return selectStoredImportRoot(options.db, options.id, options.candidateId, options.expectedRevision, options.stagedDigest);
}

export const selectOwnedImportRoot = selectImportRoot;

export function listOwnedImportSessions(db: Database, ownerId: number): ImportSession[] {
	return listImportSessions(db, ownerId);
}

export function deleteOwnedImportSession(options: ImportSessionAccessOptions & { root?: string }): void {
	const session = assertOwner(options.db, options.id, options.ownerId);
	deleteStoredImport(options.db, options.id, options.ownerId);
	try { rmSync(sessionDirectory(options.root ?? resolveRoot(), session.id), { recursive: true, force: true }); } catch { /* best effort */ }
}

export const getOwnedImportSession = getImportSessionForOwner;

function asTargetValues(raw: unknown): CreateShardFormInput {
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) validation('Reviewed target values are required');
	const value = raw as Record<string, unknown>;
	const game = value.game && typeof value.game === 'object' ? value.game as Record<string, unknown> : {};
	return {
		displayName: value.displayName as string,
		slug: value.slug as string,
		driver: value.driver as string,
		minecraftVersion: (value.minecraftVersion ?? game.version) as string | undefined,
		loaderVersion: value.loaderVersion as string | undefined,
		customServer: value.customServer as string | undefined,
		javaVersion: value.javaVersion as string | undefined,
		memoryMb: value.memoryMb as number | undefined,
		initMemoryMb: value.initMemoryMb as number | undefined,
		cpuLimit: value.cpuLimit as number | undefined,
		port: value.port as number | undefined,
		onlineMode: value.onlineMode as boolean | undefined,
		whitelistEnabled: value.whitelistEnabled as boolean | undefined,
		modpackProjectId: (value.modpackProjectId ?? game.modpackProjectId) as string | undefined,
		modpackVersionId: (value.modpackVersionId ?? game.modpackVersionId) as string | undefined,
		curseforgeSlug: value.curseforgeSlug as string | undefined,
		curseforgeFileId: value.curseforgeFileId as string | undefined,
		ftbModpackId: value.ftbModpackId as string | undefined,
		ftbVersionId: value.ftbVersionId as string | undefined
	};
}

function normalizeReviewedTarget(registry: DriverRegistry, raw: unknown): Record<string, unknown> {
	const input = asTargetValues(raw);
	if (typeof input.driver !== 'string' || !input.driver) validation('A target driver is required');
	const driver = registry.get(input.driver);
	const parsed = driver.parseCreateInput(input) as Record<string, unknown>;
	const preserveRuntime = typeof raw === 'object' && raw !== null && !Array.isArray(raw) && (raw as Record<string, unknown>).preserveRuntime === true;
	return { ...parsed, driver: input.driver, ...(preserveRuntime ? { preserveRuntime: true } : {}) };
}

function assertNotExpired(session: ImportSession): void {
	if (new Date(session.expiresAt) <= new Date() && !['succeeded', 'applied_unverified', 'failed', 'cancelled', 'expired'].includes(session.state)) {
		throw new WorldweaverError('IMPORT_EXPIRED', 'Import session has expired');
	}
}

export function reviewImportSession(options: ImportReviewOptions): ImportSession {
	let session = assertOwner(options.db, options.id, options.ownerId);
	assertNotExpired(session);
	if (session.state === 'target_create_failed') {
		const now = new Date().toISOString();
		// Clear the failed create link so the next attach enqueues a fresh CREATE_SHARD.
		const reset = options.db.run("UPDATE import_sessions SET state = 'ready_to_create', create_operation_id = NULL, revision = revision + 1, updated_at = ? WHERE id = ? AND state = 'target_create_failed' AND expires_at > ? AND revision = ?", [now, options.id, now, session.revision]);
		if (reset.changes !== 1) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import session changed before review');
		session = assertOwner(options.db, options.id, options.ownerId);
	}
	if (session.state !== 'ready_to_create') throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import session is not ready for review');
	const normalized = normalizeReviewedTarget(options.registry, options.reviewedTarget);
	return updateImportSessionReview(options.db, options.id, normalized, false, 'stopped');
}

export const confirmImportReview = reviewImportSession;

function reviewedTargetManifest(values: Record<string, unknown>): Record<string, unknown> {
	return { driver: values.driver, game: { version: values.minecraftVersion, customServer: values.customServer } };
}

function expectedIncludes(session: ImportSession): string[] {
	const inventory = session.detectedInventory ?? {};
	if (Array.isArray(inventory.includedPaths)) {
		return [...new Set(inventory.includedPaths.filter((value): value is string => typeof value === 'string').map((value) => value.replace(/^data\//, '')).filter(Boolean))].sort();
	}
	const worlds = Array.isArray(inventory.worldRoots) ? inventory.worldRoots.filter((value): value is string => typeof value === 'string').map((value) => value.replace(/^data\//, '')) : [];
	const optional = Array.isArray(inventory.optionalPaths) ? inventory.optionalPaths.filter((value): value is string => typeof value === 'string').map((value) => value.replace(/^data\//, '')) : [];
	return [...new Set([...worlds, ...optional])].sort();
}

function exactIncludes(session: ImportSession, input: unknown): boolean {
	if (!Array.isArray(input) || input.some((value) => typeof value !== 'string')) return false;
	const actual = [...new Set(input as string[])].map((value) => value.replace(/^data\//, '')).sort();
	const expected = expectedIncludes(session);
	return actual.length === expected.length && actual.every((value, index) => value === expected[index]);
}

function setFinalConfirmation(db: Database, id: string, expectedRevision: number, metadata: Record<string, unknown>, startChoice: 'start' | 'stopped'): void {
	const now = new Date().toISOString();
	const result = db.run("UPDATE import_sessions SET auto_apply_after_create = 1, start_choice = ?, recovery_metadata_json = ?, state = 'creating_target', revision = revision + 1, updated_at = ? WHERE id = ? AND expires_at > ? AND revision = ? AND state IN ('creating_target', 'ready_to_create')", [startChoice, JSON.stringify(metadata), now, id, now, expectedRevision]);
	if (result.changes !== 1) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import session changed before attachment');
}

/** Validate the destructive confirmation, then enqueue CREATE_SHARD only. */
export async function attachImportSession(options: ImportAttachOptions): Promise<{ session: ImportSession; operationId: string; shardId: string; shardSlug: string }> {
	let session = assertOwner(options.db, options.id, options.ownerId);
	assertNotExpired(session);
	if (session.state !== 'creating_target' && session.state !== 'ready_to_create') throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import session is not ready to attach');
	if (session.createOperationId) return { session, operationId: session.createOperationId, shardId: session.targetShardId ?? '', shardSlug: String(session.reviewedTargetValues?.slug ?? '') };
	if (options.confirm !== true) validation('Explicit create-and-import confirmation is required');
	if (options.sourceStopped !== true || session.sourceStopped !== true) validation('The source-stopped acknowledgement is required');
	if (!options.includeConfirmed || !exactIncludes(session, options.includePaths)) validation('The exact import include set must be confirmed');
	if (options.startChoice !== undefined && options.startChoice !== 'start') validation('Imported servers are started automatically');
	if (!session.reviewedTargetValues) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Reviewed target values are missing');
	await validateImportCompatibility({ target: reviewedTargetManifest(session.reviewedTargetValues), registry: options.registry });
	if (session.reviewedTargetValues.driver === 'minecraft.custom') {
		const customServer = String(session.reviewedTargetValues.customServer ?? '').replace(/^data\//, '');
		if (!expectedIncludes(session).includes(customServer)) validation('The selected custom JAR is not present in the imported archive');
	}

	const latest = assertOwner(options.db, options.id, options.ownerId);
	assertNotExpired(latest);
	if (latest.revision !== session.revision || latest.state !== session.state || !latest.reviewedTargetValues) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import session changed before attachment');
	session = latest;
	const startChoice = 'start' as const;
	setFinalConfirmation(options.db, options.id, session.revision, { sourceStopped: true, includePaths: options.includePaths }, startChoice);
	try {
		const result = createShardUseCase({ db: options.db, root: resolveRoot(options.root), registry: options.registry, input: session.reviewedTargetValues as unknown as CreateShardFormInput });
		linkImportCreateOperation(options.db, options.id, result.operationId);
		return { session: getImportSession(options.db, options.id, options.ownerId)!, operationId: result.operationId, shardId: result.shardId, shardSlug: result.shardSlug };
	} catch (error) {
		try { markImportTargetCreateFailed(options.db, options.id); } catch { /* preserve original error */ }
		throw error;
	}
}

export const finalizeImportAttach = attachImportSession;
export const confirmImportAttach = attachImportSession;

export function cancelOwnedImportSession(options: ImportSessionAccessOptions & { root?: string }): ImportSession {
	const session = assertOwner(options.db, options.id, options.ownerId);
	if (new Date(session.expiresAt) <= new Date() && !['succeeded', 'applied_unverified', 'failed', 'cancelled', 'expired'].includes(session.state)) {
		const expired = expireStoredImport(options.db, options.id, session.revision, session.verifyOperationId);
		if (!expired) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import session changed while it was expiring');
		if (expired.reservationId) releaseImportReservation(options.db, expired.reservationId);
		try { rmSync(sessionDirectory(options.root ?? resolveRoot(), options.id), { recursive: true, force: true }); } catch { /* best effort */ }
		return expired;
	}
	const cancelled = cancelStoredImport(options.db, options.id);
	if (session.reservationId) releaseImportReservation(options.db, session.reservationId);
	if (options.root) {
		try { rmSync(sessionDirectory(options.root, options.id), { recursive: true, force: true }); } catch { /* best effort */ }
	}
	return cancelled;
}

export const cancelImport = cancelOwnedImportSession;
