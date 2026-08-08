import { describe, it, expect, afterEach } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { inspectImport } from '../../../src/lib/server/use-cases/imports/inspect';

const root = `/tmp/worldweaver-import-inspect-${process.pid}`;
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('import inspection', () => {
	it('rejects an on-disk digest mismatch before archive parsing', async () => {
		mkdirSync(root, { recursive: true });
		const archive = join(root, 'archive.tar.zst');
		writeFileSync(archive, 'fixture');
		await expect(inspectImport({ archivePath: archive, expectedSize: 7, expectedDigest: '0'.repeat(64), diskRoot: root })).rejects.toMatchObject({ code: 'IMPORT_CHECKSUM_MISMATCH' });
	});

	it('returns safe inventory metadata while root selection is required', async () => {
		mkdirSync(join(root, 'one', 'worlds'), { recursive: true });
		mkdirSync(join(root, 'two', 'worlds'), { recursive: true });
		writeFileSync(join(root, 'one', 'worlds', 'level.dat'), 'one');
		writeFileSync(join(root, 'two', 'worlds', 'level.dat'), 'two');
		const archive = join(root, 'ambiguous.zip');
		execFileSync('zip', ['-qr', archive, 'one', 'two'], { cwd: root });
		const result = await inspectImport({ archivePath: archive, expectedSize: (await Bun.file(archive).size), diskRoot: root });
		expect(result.preflight.status).toBe('selection_required');
		expect(result.inventory.entriesScanned).toBe(0);
		expect(result.inventory.worldRoots).toEqual([]);
		if (result.preflight.status === 'selection_required') expect(result.preflight.candidates).toHaveLength(2);
	});

	it('revalidates an explicitly selected layout without rediscovering another root', async () => {
		mkdirSync(join(root, 'one', 'worlds'), { recursive: true });
		mkdirSync(join(root, 'two', 'worlds'), { recursive: true });
		writeFileSync(join(root, 'one', 'worlds', 'level.dat'), 'one');
		writeFileSync(join(root, 'two', 'worlds', 'level.dat'), 'two');
		const archive = join(root, 'ambiguous-selected.zip');
		execFileSync('zip', ['-qr', archive, 'one', 'two'], { cwd: root });
		const result = await inspectImport({ archivePath: archive, expectedSize: (await Bun.file(archive).size), diskRoot: root, selectedLayout: { kind: 'worlds', rootPath: 'two', worldsPath: 'two/worlds', mode: 'direct', source: 'container' } });
		expect(result.preflight.status).toBe('ready');
		expect(result.inventory.worldRoots).toEqual(['world']);
		expect(result.preflight.entries.some((entry) => entry.path === 'data/world/level.dat' && entry.size === 3)).toBe(true);
	});
});
