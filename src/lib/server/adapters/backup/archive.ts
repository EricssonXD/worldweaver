import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import { readJsonFile, writeJsonAtomic, moveAtomic } from '$lib/server/adapters/filesystem/atomic';
import { runProcess } from '$lib/server/adapters/runtime/process-runner';
import { WorldweaverError } from '$lib/server/core/errors';
import { assertInside } from '$lib/server/adapters/filesystem/path-guard';

// ── Backup manifest ────────────────────────────────────────────────────

export interface BackupManifest {
	schemaVersion: 1;
	backupId: string;
	shardId: string;
	shardSlug: string;
	createdAt: string;
	/** SHA-256 of shard.json at backup time. */
	manifestHash: string;
	archiveSizeBytes: number;
	sha256: string;
	consistencyMethod: 'save-commands' | 'stopped';
}

export function validateBackupManifest(data: unknown): BackupManifest | null {
	if (typeof data !== 'object' || data === null) return null;
	const m = data as Record<string, unknown>;

	if (m.schemaVersion !== 1) return null;
	if (typeof m.backupId !== 'string' || m.backupId.length === 0) return null;
	if (typeof m.shardId !== 'string' || m.shardId.length === 0) return null;
	if (typeof m.shardSlug !== 'string') return null;
	if (typeof m.createdAt !== 'string') return null;
	if (typeof m.manifestHash !== 'string' || !/^[0-9a-f]{64}$/.test(m.manifestHash)) return null;
	if (typeof m.archiveSizeBytes !== 'number') return null;
	if (typeof m.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(m.sha256)) return null;
	if (m.consistencyMethod !== 'save-commands' && m.consistencyMethod !== 'stopped') return null;

	return m as unknown as BackupManifest;
}

/** Stream a SHA-256 of a file — worlds can be gigabytes, so never buffer. */
export async function hashFile(filePath: string): Promise<string> {
	return new Promise((resolvePromise, reject) => {
		const hash = createHash('sha256');
		const stream = createReadStream(filePath);
		stream.on('data', (chunk) => hash.update(chunk));
		stream.on('end', () => resolvePromise(hash.digest('hex')));
		stream.on('error', reject);
	});
}

export function hashText(text: string): string {
	return createHash('sha256').update(text).digest('hex');
}

// ── Archive creation (WW-070) ─────────────────────────────────────────

export interface CreateBackupInput {
	shardRoot: string;
	manifest: ShardManifestV1;
	consistencyMethod: 'save-commands' | 'stopped';
	/** <root>/tmp/<operation-id> — workspace for the atomic publish. */
	tmpWorkspace: string;
}

export interface CreatedBackup {
	backupId: string;
	archivePath: string;
	manifestPath: string;
	backupManifest: BackupManifest;
}

export function backupIdFromDate(date = new Date()): string {
	return date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '');
}

/**
 * Archive `<shardRoot>/data/` into `backups/<backupId>.tar.zst` + `.json`.
 * The archive is created in a temp workspace and both files are renamed
 * into place atomically. Only `data/` is archived — backups, compose, and
 * panel files live outside it.
 */
export async function createBackupArchive(input: CreateBackupInput): Promise<CreatedBackup> {
	const { shardRoot, manifest, consistencyMethod, tmpWorkspace } = input;
	const backupId = backupIdFromDate();
	const dataDir = join(shardRoot, 'data');
	if (!existsSync(dataDir)) {
		throw new WorldweaverError('BACKUP_FAILED', 'Shard data directory does not exist');
	}

	const tmpDir = join(tmpWorkspace, backupId);
	mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
	const tmpArchive = join(tmpDir, `${backupId}.tar.zst`);

	const result = await runProcess({
		executable: 'tar',
		args: ['--zstd', '-cf', tmpArchive, '-C', shardRoot, 'data'],
		timeoutMs: 600_000
	});
	if (result.exitCode !== 0) {
		throw new WorldweaverError(
			'BACKUP_FAILED',
			`tar failed: ${result.stderr || result.stdout}`,
			{ backupId, exitCode: result.exitCode }
		);
	}

	const backupManifest: BackupManifest = {
		schemaVersion: 1,
		backupId,
		shardId: manifest.id,
		shardSlug: manifest.slug,
		createdAt: new Date().toISOString(),
		manifestHash: hashText(JSON.stringify(manifest)),
		archiveSizeBytes: statSync(tmpArchive).size,
		sha256: await hashFile(tmpArchive),
		consistencyMethod
	};

	// Publish atomically: same filesystem, rename into place.
	const backupsDir = join(shardRoot, 'backups');
	if (!existsSync(backupsDir)) mkdirSync(backupsDir, { recursive: true, mode: 0o700 });

	const tmpManifest = join(tmpDir, `${backupId}.json`);
	writeJsonAtomic(tmpManifest, backupManifest);

	const archivePath = join(backupsDir, `${backupId}.tar.zst`);
	const manifestPath = join(backupsDir, `${backupId}.json`);
	moveAtomic(tmpArchive, archivePath);
	moveAtomic(tmpManifest, manifestPath);

	return { backupId, archivePath, manifestPath, backupManifest };
}

// ── Reading (never trust the filename alone) ───────────────────────────

/** Backup ids are single path segments (see backupIdFromDate); anything else could escape backups/. */
function backupFile(backupsDir: string, backupId: string, extension: '.json' | '.tar.zst'): string | null {
	if (!/^[A-Za-z0-9._-]+$/.test(backupId) || backupId.includes('..')) return null;
	return assertInside(backupsDir, `${backupId}${extension}`);
}

export function backupArchivePath(backupsDir: string, backupId: string): string {
	const path = backupFile(backupsDir, backupId, '.tar.zst');
	if (!path) throw new WorldweaverError('VALIDATION_FAILED', 'Invalid backup id');
	return path;
}

export function readBackupManifest(backupsDir: string, backupId: string): BackupManifest | null {
	const manifestPath = backupFile(backupsDir, backupId, '.json');
	if (!manifestPath || !existsSync(manifestPath)) return null;
	try {
		return validateBackupManifest(readJsonFile(manifestPath));
	} catch {
		return null;
	}
}

export function listBackups(backupsDir: string): BackupManifest[] {
	if (!existsSync(backupsDir)) return [];

	const manifests: BackupManifest[] = [];
	for (const file of readdirSync(backupsDir)) {
		if (!file.endsWith('.json')) continue;
		const parsed = readBackupManifest(backupsDir, file.slice(0, -'.json'.length));
		if (parsed) manifests.push(parsed);
	}
	return manifests.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
