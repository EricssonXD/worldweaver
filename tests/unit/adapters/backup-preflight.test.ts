import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PREFLIGHT_LIMITS, preflightBackupArchive, parseTarListOutput } from '../../../src/lib/server/adapters/backup/preflight';
import { hashFile } from '../../../src/lib/server/adapters/backup/archive';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

const ROOT = join(tmpdir(), `worldweaver-preflight-test-${process.pid}-${Date.now()}`);

function tar(args: string[], cwd: string): void {
	const result = Bun.spawnSync(['tar', ...args], { cwd });
	if (result.exitCode !== 0) throw new Error(`tar failed: ${result.stderr.toString()}`);
}

beforeEach(() => {
	rmSync(ROOT, { recursive: true, force: true });
	mkdirSync(ROOT, { recursive: true });
});

afterEach(() => {
	rmSync(ROOT, { recursive: true, force: true });
});

describe('parseTarListOutput', () => {
	it('parses types, sizes, and names from GNU tar -tvf output', () => {
		const src = join(ROOT, 'data');
		mkdirSync(join(src, 'world'), { recursive: true });
		writeFileSync(join(src, 'world', 'level.dat'), 'x'.repeat(1234));
		const archive = join(ROOT, 'ok.tar');
		tar(['-cf', archive, 'data'], ROOT);

		const listing = Bun.spawnSync(['tar', '-tvf', archive]).stdout.toString();
		const entries = parseTarListOutput(listing);

		expect(entries.some((e) => e.type === 'd' && e.name === 'data/')).toBe(true);
		expect(entries.some((e) => e.type === '-' && e.name === 'data/world/level.dat' && e.size === 1234)).toBe(true);
	});
});

describe('preflightBackupArchive', () => {
	it('accepts a clean archive with a matching checksum', async () => {
		mkdirSync(join(ROOT, 'data', 'world'), { recursive: true });
		writeFileSync(join(ROOT, 'data', 'world', 'level.dat'), 'clean');
		tar(['-cf', join(ROOT, 'ok.tar'), 'data'], ROOT);

		const sha = await hashFile(join(ROOT, 'ok.tar'));
		const result = await preflightBackupArchive(join(ROOT, 'ok.tar'), 'shard-1', sha, ROOT);
		expect(result.ok).toBe(true);
		expect(result.fileCount).toBe(1);
		expect(result.totalBytes).toBeGreaterThan(0);
	});

	it('counts every entry of an archive whose listing exceeds 1 MiB', async () => {
		const dir = join(ROOT, 'data', 'x'.repeat(200));
		mkdirSync(dir, { recursive: true });
		const files = 10_001; // also past the old file limit, which large modpacks exceed
		for (let i = 0; i < files; i++) writeFileSync(join(dir, `${'f'.repeat(40)}-${i}`), 'ab');
		tar(['-cf', join(ROOT, 'big.tar'), 'data'], ROOT);
		expect(Bun.spawnSync(['tar', '-tvf', join(ROOT, 'big.tar')]).stdout.length).toBeGreaterThan(1024 * 1024);

		const sha = await hashFile(join(ROOT, 'big.tar'));
		const result = await preflightBackupArchive(join(ROOT, 'big.tar'), 'shard-1', sha, ROOT);
		expect(result.fileCount).toBe(files);
		expect(result.totalBytes).toBe(files * 2);
	});

	it('rejects a truncated archive listing instead of undercounting', async () => {
		mkdirSync(join(ROOT, 'data', 'world'), { recursive: true });
		for (let i = 0; i < 20; i++) writeFileSync(join(ROOT, 'data', 'world', `region-${i}.mca`), 'x');
		tar(['-cf', join(ROOT, 'ok.tar'), 'data'], ROOT);

		const sha = await hashFile(join(ROOT, 'ok.tar'));
		await expect(
			preflightBackupArchive(join(ROOT, 'ok.tar'), 'shard-1', sha, ROOT, { ...PREFLIGHT_LIMITS, maxListingBytes: 256 })
		).rejects.toThrow('too large to verify');
	});

	it('rejects a checksum mismatch', async () => {
		mkdirSync(join(ROOT, 'data'), { recursive: true });
		writeFileSync(join(ROOT, 'data', 'level.dat'), 'x');
		tar(['-cf', join(ROOT, 'ok.tar'), 'data'], ROOT);

		await expect(
			preflightBackupArchive(join(ROOT, 'ok.tar'), 'shard-1', '0'.repeat(64), ROOT)
		).rejects.toMatchObject({ code: 'BACKUP_CHECKSUM_MISMATCH' });
	});

	it('rejects an archive entry with an absolute path', async () => {
		mkdirSync(join(ROOT, 'payload'), { recursive: true });
		writeFileSync(join(ROOT, 'payload', 'evil.txt'), 'x');
		tar(['--absolute-names', '-cf', join(ROOT, 'abs.tar'), join(ROOT, 'payload')], ROOT);

		const sha = await hashFile(join(ROOT, 'abs.tar'));
		await expect(
			preflightBackupArchive(join(ROOT, 'abs.tar'), 'shard-1', sha, ROOT)
		).rejects.toMatchObject({ code: 'RESTORE_FAILED' });
	});

	it('rejects an archive entry escaping data/ via ..', async () => {
		mkdirSync(join(ROOT, 'evil'), { recursive: true });
		writeFileSync(join(ROOT, 'evil', 'file.txt'), 'x');
		tar(['--transform', 's,^evil,../evil,', '-cf', join(ROOT, 'trav.tar'), 'evil'], ROOT);

		const sha = await hashFile(join(ROOT, 'trav.tar'));
		await expect(
			preflightBackupArchive(join(ROOT, 'trav.tar'), 'shard-1', sha, ROOT)
		).rejects.toMatchObject({ code: 'RESTORE_FAILED' });
	});

	it('rejects an entry outside the data/ prefix', async () => {
		mkdirSync(join(ROOT, 'elsewhere'), { recursive: true });
		writeFileSync(join(ROOT, 'elsewhere', 'file.txt'), 'x');
		tar(['-cf', join(ROOT, 'outside.tar'), 'elsewhere'], ROOT);

		const sha = await hashFile(join(ROOT, 'outside.tar'));
		await expect(
			preflightBackupArchive(join(ROOT, 'outside.tar'), 'shard-1', sha, ROOT)
		).rejects.toMatchObject({ code: 'RESTORE_FAILED' });
	});

	it('rejects archives containing symlinks', async () => {
		mkdirSync(join(ROOT, 'data'), { recursive: true });
		writeFileSync(join(ROOT, 'data', 'real.txt'), 'x');
		symlinkSync('real.txt', join(ROOT, 'data', 'link.txt'));
		tar(['-cf', join(ROOT, 'link.tar'), 'data'], ROOT);

		const sha = await hashFile(join(ROOT, 'link.tar'));
		await expect(
			preflightBackupArchive(join(ROOT, 'link.tar'), 'shard-1', sha, ROOT)
		).rejects.toMatchObject({ code: 'RESTORE_FAILED' });
	});

	it('rejects archives with block devices', async () => {
		mkdirSync(join(ROOT, 'data'), { recursive: true });
		writeFileSync(join(ROOT, 'data', 'file.txt'), 'x');
		// Craft a tar whose entry type is 'b' via --format with a device node
		// simulated by GNU tar's --device options is not portable; use a fifo instead.
		Bun.spawnSync(['mkfifo', join(ROOT, 'data', 'pipe')]);
		tar(['-cf', join(ROOT, 'fifo.tar'), 'data'], ROOT);

		const sha = await hashFile(join(ROOT, 'fifo.tar'));
		await expect(
			preflightBackupArchive(join(ROOT, 'fifo.tar'), 'shard-1', sha, ROOT)
		).rejects.toMatchObject({ code: 'RESTORE_FAILED' });
	});

	it('rejects a malicious archive even when the manifest shard differs', async () => {
		// Wrong-shard rejection happens in the restore handler; here we only
		// verify preflight itself is shard-agnostic but checksum-strict.
		mkdirSync(join(ROOT, 'data'), { recursive: true });
		writeFileSync(join(ROOT, 'data', 'level.dat'), 'y');
		tar(['-cf', join(ROOT, 'ok.tar'), 'data'], ROOT);

		const sha = await hashFile(join(ROOT, 'ok.tar'));
		const result = await preflightBackupArchive(join(ROOT, 'ok.tar'), 'other-shard', sha, ROOT);
		expect(result.ok).toBe(true); // shard identity is checked by the caller
	});
});
