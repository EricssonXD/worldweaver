import { statfsSync } from 'node:fs';
import { hashFile } from './archive';
import { runProcess } from '$lib/server/adapters/runtime/process-runner';
import { WorldweaverError } from '$lib/server/core/errors';

// v0.1 safety limits for restored archives.
export const PREFLIGHT_LIMITS = {
	maxFiles: 100_000, // large modpacks exceed 10,000
	maxTotalBytes: 50 * 1024 ** 3, // 50 GiB
	maxFileBytes: 8 * 1024 ** 3, // 8 GiB
	// `tar -tv` listing cap: ~335 bytes per allowed file; a longer listing is rejected, never cut short.
	maxListingBytes: 32 * 1024 ** 2
} as const;

export interface PreflightResult {
	ok: true;
	fileCount: number;
	totalBytes: number;
	maxFileBytes: number;
}

interface TarEntry {
	type: string; // d, -, l, c, b, p
	size: number;
	name: string;
}

/**
 * Parse GNU `tar -tvf` output. Entries start with a type char in
 * `dl-cbp`; continuation lines for wrapped long names start with a
 * space, and `tar:` lines are warnings. Robust enough for a v0.1
 * safety check on attacker-untrusted archives.
 */
export function parseTarListOutput(output: string): TarEntry[] {
	const entries: TarEntry[] = [];
	for (const rawLine of output.split('\n')) {
		if (!rawLine.trim()) continue;
		if (rawLine.startsWith('tar:')) continue;
		if (rawLine.startsWith(' ')) continue; // wrapped continuation

		const type = rawLine[0];
		if (!'dl-cbp'.includes(type)) continue;
		const fields = rawLine.split(/\s+/);
		if (fields.length < 5) continue;

		const size = Number(fields[2]);
		// Name = everything after date (and time, when tar prints it for
		// recent files; files older than 6 months show a bare year).
		let nameFields = fields.slice(4);
		if (nameFields.length > 0 && /^\d{2}:\d{2}$/.test(nameFields[0])) nameFields = nameFields.slice(1);
		const name = nameFields.join(' ').replace(/\s+$/, '');
		entries.push({ type, size: Number.isFinite(size) ? size : 0, name });
	}
	return entries;
}

function assertSafeTarPath(name: string): void {
	const clean = name.endsWith('/') ? name.slice(0, -1) : name;
	if (clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) {
		throw new WorldweaverError('RESTORE_FAILED', `Archive contains an absolute path: ${name}`);
	}
	const segments = clean.split('/');
	if (segments.includes('..')) {
		throw new WorldweaverError('RESTORE_FAILED', `Archive contains a path traversal: ${name}`);
	}
	if (segments[0] !== 'data') {
		throw new WorldweaverError('RESTORE_FAILED', `Archive entry escapes the data directory: ${name}`);
	}
}

/**
 * Reject unsafe or corrupt backups before any shard data is touched:
 * checksum, shard identity, safe paths, no links/devices, file count,
 * total size, per-file size, and available disk space.
 */
export async function preflightBackupArchive(
	archivePath: string,
	expectedShardId: string,
	expectedSha256: string,
	diskRoot: string,
	limits: { [K in keyof typeof PREFLIGHT_LIMITS]: number } = PREFLIGHT_LIMITS
): Promise<PreflightResult> {
	const { maxFiles, maxTotalBytes, maxFileBytes, maxListingBytes } = limits;

	const checksum = await hashFile(archivePath);
	if (checksum !== expectedSha256) {
		throw new WorldweaverError(
			'BACKUP_CHECKSUM_MISMATCH',
			'Backup archive checksum does not match its manifest'
		);
	}

	const result = await runProcess({
		executable: 'tar',
		args: ['-tvf', archivePath],
		timeoutMs: 120_000,
		maxOutputBytes: maxListingBytes
	});
	if (result.exitCode !== 0) {
		throw new WorldweaverError('RESTORE_FAILED', `Cannot list archive: ${result.stderr || result.stdout}`);
	}
	// A cut-off listing would undercount files and bytes; never treat it as complete.
	if (result.stdoutTruncated) {
		throw new WorldweaverError('RESTORE_FAILED', 'Archive listing is too large to verify');
	}

	const entries = parseTarListOutput(result.stdout);
	let fileCount = 0;
	let totalBytes = 0;

	for (const entry of entries) {
		assertSafeTarPath(entry.name);
		if (entry.type === 'l' || entry.type === 'c' || entry.type === 'b' || entry.type === 'p') {
			throw new WorldweaverError(
				'RESTORE_FAILED',
				`Archive contains a forbidden entry type (${entry.type}): ${entry.name}`
			);
		}
		if (entry.type === '-') {
			fileCount++;
			totalBytes += entry.size;
			if (fileCount > maxFiles) {
				throw new WorldweaverError('RESTORE_FAILED', `Archive exceeds the file count limit (${maxFiles})`);
			}
			if (entry.size > maxFileBytes) {
				throw new WorldweaverError('RESTORE_FAILED', `Archive file exceeds the size limit: ${entry.name}`);
			}
			if (totalBytes > maxTotalBytes) {
				throw new WorldweaverError('RESTORE_FAILED', 'Archive exceeds the total size limit');
			}
		}
	}

	// Available disk space must cover the restored data plus margin.
	try {
		const stat = statfsSync(diskRoot);
		const available = stat.bavail * stat.bsize;
		const needed = totalBytes + 64 * 1024 ** 2;
		if (available < needed) {
			throw new WorldweaverError(
				'RESTORE_FAILED',
				`Not enough free disk space: need ${needed}, have ${available}`
			);
		}
	} catch (err) {
		if (err instanceof WorldweaverError) throw err;
		// statfs unavailable — proceed without the disk-space estimate.
	}

	return { ok: true, fileCount, totalBytes, maxFileBytes };
}
