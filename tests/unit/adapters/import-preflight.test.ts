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
			if (!result.ok) throw new Error('expected canonical preflight');
			await extractImportArchive(archive, destination, result.layout);
			expect(readFileSync(join(destination, 'data', 'world', 'level.dat'), 'utf8')).toBe('world');
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
}

for (const wrapper of ['', 'server']) {
	it(`normalizes ${wrapper ? 'server/worlds' : 'worlds'} ZIP imports`, async () => {
		const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-layout-'));
		try {
			const serverRoot = wrapper ? join(root, wrapper) : root;
			mkdirSync(join(serverRoot, 'worlds', 'region'), { recursive: true });
			writeFileSync(join(serverRoot, 'worlds', 'level.dat'), 'world');
			writeFileSync(join(serverRoot, 'worlds', 'region', 'r.0.0.mca'), 'region');
			writeFileSync(join(serverRoot, 'server.properties'), 'level-name=world');
			writeFileSync(join(serverRoot, 'eula.txt'), 'eula=true');
			const archive = join(root, `${wrapper || 'root'}-worlds.zip`);
			execFileSync('zip', ['-qr', archive, wrapper || 'worlds', ...(wrapper ? [] : ['server.properties', 'eula.txt'])], { cwd: root });
			const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
			expect(result.entries.some((entry) => entry.path === 'data/world/level.dat')).toBe(true);
			expect(result.entries.some((entry) => entry.path === 'data/worlds')).toBe(false);
			const destination = join(root, 'out');
			if (!result.ok) throw new Error('expected legacy preflight');
			await extractImportArchive(archive, destination, result.layout);
			expect(readFileSync(join(destination, 'data', 'world', 'level.dat'), 'utf8')).toBe('world');
			expect(readFileSync(join(destination, 'data', 'world', 'region', 'r.0.0.mca'), 'utf8')).toBe('region');
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
}

it('normalizes named world roots inside worlds/', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-named-'));
	try {
		mkdirSync(join(root, 'worlds', 'world'), { recursive: true });
		mkdirSync(join(root, 'worlds', 'world_nether'), { recursive: true });
		writeFileSync(join(root, 'worlds', 'world', 'level.dat'), 'overworld');
		writeFileSync(join(root, 'worlds', 'world_nether', 'level.dat'), 'nether');
		writeFileSync(join(root, 'server.properties'), 'level-name=world');
		const archive = join(root, 'named.zip');
		execFileSync('zip', ['-qr', archive, 'worlds', 'server.properties'], { cwd: root });
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		expect(result.entries.some((entry) => entry.path === 'data/world/level.dat')).toBe(true);
		expect(result.entries.some((entry) => entry.path === 'data/world_nether/level.dat')).toBe(true);
		const destination = join(root, 'out');
		if (!result.ok) throw new Error('expected named preflight');
		await extractImportArchive(archive, destination, result.layout);
		expect(readFileSync(join(destination, 'data', 'world_nether', 'level.dat'), 'utf8')).toBe('nether');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('rejects ambiguous worlds roots', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-ambiguous-'));
	try {
		for (const name of ['one', 'two']) {
			mkdirSync(join(root, name, 'worlds'), { recursive: true });
			writeFileSync(join(root, name, 'worlds', 'level.dat'), name);
			writeFileSync(join(root, name, 'server.properties'), 'level-name=world');
		}
		const archive = join(root, 'ambiguous.zip');
		execFileSync('zip', ['-qr', archive, 'one', 'two'], { cwd: root });
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.status).toBe('selection_required');
			expect(result.candidates).toHaveLength(2);
			expect(result.candidates.map((candidate) => candidate.rootPath)).toEqual(['one', 'two']);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('uses one valid launcher as fallback without copying or executing it', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-launcher-'));
	try {
		mkdirSync(join(root, 'server', 'worlds'), { recursive: true });
		writeFileSync(join(root, 'server', 'worlds', 'level.dat'), 'world');
		writeFileSync(join(root, 'server', 'start;touch-PWNED.sh'), 'touch PWNED');
		const archive = join(root, 'launcher.zip');
		execFileSync('zip', ['-qr', archive, 'server'], { cwd: root });
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.layout.kind).toBe('worlds');
			const destination = join(root, 'out');
			await extractImportArchive(archive, destination, result.layout);
			expect(readFileSync(join(destination, 'data', 'world', 'level.dat'), 'utf8')).toBe('world');
			expect(() => readFileSync(join(root, 'PWNED'))).toThrow();
			expect(() => readFileSync(join(destination, 'data', 'world', 'start;touch-PWNED.sh'))).toThrow();
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('prioritizes one server.properties root over launcher roots', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-precedence-'));
	try {
		for (const name of ['properties', 'launcher']) {
			mkdirSync(join(root, name, 'worlds'), { recursive: true });
			writeFileSync(join(root, name, 'worlds', 'level.dat'), name);
			writeFileSync(join(root, name, 'start.sh'), 'never execute');
		}
		writeFileSync(join(root, 'properties', 'server.properties'), 'level-name=world');
		const archive = join(root, 'precedence.zip');
		execFileSync('zip', ['-qr', archive, 'properties', 'launcher'], { cwd: root });
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.layout).toMatchObject({ rootPath: 'properties', worldsPath: 'properties/worlds' });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('requires selection when multiple launcher roots are the only markers', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-launcher-ambiguous-'));
	try {
		for (const name of ['one', 'two']) {
			mkdirSync(join(root, name, 'worlds'), { recursive: true });
			writeFileSync(join(root, name, 'worlds', 'level.dat'), name);
			writeFileSync(join(root, name, 'start.sh'), 'never execute');
		}
		const archive = join(root, 'launcher-ambiguous.zip');
		execFileSync('zip', ['-qr', archive, 'one', 'two'], { cwd: root });
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.status).toBe('selection_required');
			expect(result.candidates).toHaveLength(2);
			expect(result.candidates.every((candidate) => candidate.evidence[0] === 'launcher')).toBe(true);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('does not treat a directory named level.dat as world data', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-directory-marker-'));
	try {
		mkdirSync(join(root, 'server', 'worlds', 'level.dat'), { recursive: true });
		writeFileSync(join(root, 'server', 'server.properties'), 'level-name=world');
		const archive = join(root, 'directory-marker.zip');
		execFileSync('zip', ['-qr', archive, 'server'], { cwd: root });
		await expect(preflightImportArchive({ archivePath: archive, diskRoot: root })).rejects.toMatchObject({ code: 'IMPORT_ROOT_NOT_FOUND' });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('returns bounded manual candidates when markers are absent', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-manual-'));
	try {
		for (const name of ['one', 'two']) {
			mkdirSync(join(root, name, 'worlds'), { recursive: true });
			writeFileSync(join(root, name, 'worlds', 'level.dat'), name);
		}
		const archive = join(root, 'manual.zip');
		execFileSync('zip', ['-qr', archive, 'one', 'two'], { cwd: root });
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.status).toBe('selection_required');
			expect(result.candidates.every((candidate) => candidate.evidence[0] === 'manual')).toBe(true);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('keeps markerless archives with no safe world candidate as hard failures', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-no-root-'));
	try {
		writeFileSync(join(root, 'README.txt'), 'not a world');
		const archive = join(root, 'empty.zip');
		execFileSync('zip', ['-q', archive, 'README.txt'], { cwd: root });
		await expect(preflightImportArchive({ archivePath: archive, diskRoot: root })).rejects.toMatchObject({ code: 'IMPORT_ROOT_NOT_FOUND' });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('extracts the explicitly selected root from an ambiguous archive', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-selected-'));
	try {
		for (const name of ['one', 'two']) {
			mkdirSync(join(root, name, 'worlds'), { recursive: true });
			writeFileSync(join(root, name, 'worlds', 'level.dat'), name);
		}
		const archive = join(root, 'selected.zip');
		execFileSync('zip', ['-qr', archive, 'one', 'two'], { cwd: root });
		const layout = { kind: 'worlds' as const, rootPath: 'two', worldsPath: 'two/worlds', mode: 'direct' as const, source: 'container' as const };
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root, selectedLayout: layout });
		expect(result.status).toBe('ready');
		const destination = join(root, 'out');
		await extractImportArchive(archive, destination, layout);
		expect(readFileSync(join(destination, 'data', 'world', 'level.dat'), 'utf8')).toBe('two');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('rejects archive-relative layout fields that are unsafe', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-layout-invalid-'));
	try {
		mkdirSync(join(root, 'worlds'), { recursive: true });
		writeFileSync(join(root, 'worlds', 'level.dat'), 'world');
		const archive = join(root, 'invalid-layout.zip');
		execFileSync('zip', ['-qr', archive, 'worlds'], { cwd: root });
		await expect(preflightImportArchive({ archivePath: archive, diskRoot: root, selectedLayout: { kind: 'worlds', rootPath: '../outside', worldsPath: '../outside/worlds', mode: 'direct', source: 'container' } })).rejects.toThrow();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('excludes runtime files from canonical and legacy layouts', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-exclusions-'));
	try {
		mkdirSync(join(root, 'data', 'world', 'mods'), { recursive: true });
		writeFileSync(join(root, 'data', 'world', 'level.dat'), 'world');
		writeFileSync(join(root, 'data', 'world', 'mods', 'bad.jar'), 'jar');
		writeFileSync(join(root, 'data', 'world', 'server.properties'), 'secret');
		const archive = join(root, 'excluded.zip');
		execFileSync('zip', ['-qr', archive, 'data'], { cwd: root });
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		if (!result.ok) throw new Error('expected canonical preflight');
		expect(result.entries.some((entry) => entry.path.includes('mods') || entry.path.endsWith('.jar') || entry.path.endsWith('server.properties'))).toBe(false);
		const destination = join(root, 'out');
		await extractImportArchive(archive, destination, result.layout);
		expect(() => readFileSync(join(destination, 'data', 'world', 'mods', 'bad.jar'))).toThrow();
		expect(readFileSync(join(destination, 'data', 'world', 'level.dat'), 'utf8')).toBe('world');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('does not move server files from a direct worlds container', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-direct-exclusions-'));
	try {
		mkdirSync(join(root, 'server', 'worlds', 'mods'), { recursive: true });
		writeFileSync(join(root, 'server', 'worlds', 'level.dat'), 'world');
		writeFileSync(join(root, 'server', 'worlds', 'eula.txt'), 'eula');
		writeFileSync(join(root, 'server', 'worlds', 'mods', 'bad.jar'), 'jar');
		writeFileSync(join(root, 'server', 'server.properties'), 'level-name=world');
		const archive = join(root, 'direct-excluded.zip');
		execFileSync('zip', ['-qr', archive, 'server'], { cwd: root });
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		if (!result.ok) throw new Error('expected direct preflight');
		const destination = join(root, 'out');
		await extractImportArchive(archive, destination, result.layout);
		expect(readFileSync(join(destination, 'data', 'world', 'level.dat'), 'utf8')).toBe('world');
		expect(() => readFileSync(join(destination, 'data', 'world', 'eula.txt'))).toThrow();
		expect(() => readFileSync(join(destination, 'data', 'world', 'mods', 'bad.jar'))).toThrow();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('rejects canonical and legacy roots mixed in one archive', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-mixed-'));
	try {
		mkdirSync(join(root, 'data', 'world'), { recursive: true });
		writeFileSync(join(root, 'data', 'world', 'level.dat'), 'canonical');
		mkdirSync(join(root, 'backup', 'worlds'), { recursive: true });
		writeFileSync(join(root, 'backup', 'worlds', 'level.dat'), 'legacy');
		const archive = join(root, 'mixed.zip');
		execFileSync('zip', ['-qr', archive, 'data', 'backup'], { cwd: root });
		await expect(preflightImportArchive({ archivePath: archive, diskRoot: root })).rejects.toThrow('mixes canonical data');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
