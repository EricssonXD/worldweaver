import { readdirSync, lstatSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Database } from 'bun:sqlite';
import type { Catalog } from '$lib/server/contracts/catalog';
import type { DriverRegistry } from '$lib/server/drivers/registry';
import type { CreateShardFormInput } from '$lib/server/use-cases/shards/create-shard';
import type { ImportSession } from '$lib/server/core/import';
import { WorldweaverError } from '$lib/server/core/errors';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { stageImportArchive, IMPORT_STAGING_LIMITS } from '$lib/server/adapters/import/staging';
import { IMPORT_PREFLIGHT_LIMITS } from '$lib/server/adapters/import/preflight';
import {
	cancelImportSession as cancelStoredImport,
	deleteImportSession as deleteStoredImport,
	createImportSession as createStoredImport,
	finalizeImportSession as finalizeStoredImport,
	getImportSession,
	listImportSessions,
	linkImportCreateOperation,
	markImportTargetCreateFailed,
	reserveImport,
	releaseImportReservation,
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
	catalog: Catalog;
	root?: string;
	sourceStopped: boolean;
	includePaths: unknown;
	includeConfirmed: boolean;
	startChoice: unknown;
	confirm: boolean;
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
	return driver.parseCreateInput(input) as Record<string, unknown>;
}

export function reviewImportSession(options: ImportReviewOptions): ImportSession {
	let session = assertOwner(options.db, options.id, options.ownerId);
	if (session.state === 'target_create_failed') {
		options.db.run("UPDATE import_sessions SET state = 'ready_to_create', updated_at = ? WHERE id = ?", [new Date().toISOString(), options.id]);
		session = assertOwner(options.db, options.id, options.ownerId);
	}
	if (session.state !== 'ready_to_create') throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import session is not ready for review');
	const normalized = normalizeReviewedTarget(options.registry, options.reviewedTarget);
	return updateImportSessionReview(options.db, options.id, normalized, false, 'stopped');
}

export const confirmImportReview = reviewImportSession;

function reviewedTargetManifest(values: Record<string, unknown>): Record<string, unknown> {
	return {
		driver: values.driver,
		game: {
			version: values.minecraftVersion,
			modpackProjectId: values.modpackProjectId,
			modpackVersionId: values.modpackVersionId
		}
	};
}

function expectedIncludes(session: ImportSession): string[] {
	const inventory = session.detectedInventory ?? {};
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

function setFinalConfirmation(db: Database, id: string, metadata: Record<string, unknown>, startChoice: 'start' | 'stopped'): void {
	db.run('UPDATE import_sessions SET auto_apply_after_create = 1, start_choice = ?, recovery_metadata_json = ?, updated_at = ? WHERE id = ?', [startChoice, JSON.stringify(metadata), new Date().toISOString(), id]);
}

/** Validate the destructive confirmation, then enqueue CREATE_SHARD only. */
export async function attachImportSession(options: ImportAttachOptions): Promise<{ session: ImportSession; operationId: string; shardId: string; shardSlug: string }> {
	const session = assertOwner(options.db, options.id, options.ownerId);
	if (session.state !== 'creating_target' && session.state !== 'ready_to_create') throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import session is not ready to attach');
	if (session.createOperationId) return { session, operationId: session.createOperationId, shardId: session.targetShardId ?? '', shardSlug: String(session.reviewedTargetValues?.slug ?? '') };
	if (options.confirm !== true) validation('Explicit create-and-import confirmation is required');
	if (options.sourceStopped !== true || session.sourceStopped !== true) validation('The source-stopped acknowledgement is required');
	if (!options.includeConfirmed || !exactIncludes(session, options.includePaths)) validation('The exact import include set must be confirmed');
	if (options.startChoice !== 'start' && options.startChoice !== 'stopped') validation('A start choice is required');
	if (!session.reviewedTargetValues) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Reviewed target values are missing');
	await validateImportCompatibility({ target: reviewedTargetManifest(session.reviewedTargetValues), catalog: options.catalog });

	const startChoice = options.startChoice;
	setFinalConfirmation(options.db, options.id, { sourceStopped: true, includePaths: options.includePaths }, startChoice);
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
	const cancelled = cancelStoredImport(options.db, options.id);
	if (session.reservationId) releaseImportReservation(options.db, session.reservationId);
	if (options.root) {
		try { rmSync(sessionDirectory(options.root, options.id), { recursive: true, force: true }); } catch { /* best effort */ }
	}
	return cancelled;
}

export const cancelImport = cancelOwnedImportSession;
