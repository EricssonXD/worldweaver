import { describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractImportArchive, preflightImportArchive } from '../../../src/lib/server/adapters/import/preflight';

for (const format of ['tar', 'zip'] as const) {
	it(`accepts and extracts ${format} imports`, async () => {
		const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-'));
		try {
			mkdirSync(join(root, 'data', 'world'), { recursive: true });
			writeFileSync(join(root, 'data', 'world', 'level.dat'), 'world');
			const archive = join(root, `world.${format}`);
			if (format === 'tar') execFileSync('tar', ['-cf', archive, '-C', root, '--format=ustar', 'data']);
			else execFileSync('zip', ['-qr', archive, 'data'], { cwd: root });
			const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
			expect(result.entries.some((entry) => entry.path === 'data')).toBe(true);
			const destination = join(root, 'out');
			await extractImportArchive(archive, destination);
			expect(readFileSync(join(destination, 'data', 'world', 'level.dat'), 'utf8')).toBe('world');
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
}
