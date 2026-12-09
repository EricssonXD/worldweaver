import { describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

it('extracts ZIP entries with pattern characters in their names', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-pattern-name-'));
	try {
		const entries = ['[1.21.1] SecurityCraft v1.10.2.1.jar', 'mod*name.jar', 'mod?name.jar', 'mod]name.jar'];
		mkdirSync(join(root, 'data', 'world', 'mods'), { recursive: true });
		for (const entry of entries) writeFileSync(join(root, 'data', 'world', 'mods', entry), 'securitycraft');
		const archive = join(root, 'pattern-name.zip');
		execFileSync('zip', ['-qr', archive, 'data'], { cwd: root });
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		if (!result.ok) throw new Error('expected canonical preflight');
		const destination = join(root, 'out');
		await extractImportArchive(archive, destination, result.layout, undefined, result.archiveEntries);
		for (const entry of entries) expect(readFileSync(join(destination, 'data', 'world', 'mods', entry), 'utf8')).toBe('securitycraft');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

for (const wrapper of ['', 'server']) {
	it(`preserves ${wrapper ? 'server/worlds' : 'worlds'} ZIP roots`, async () => {
		const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-layout-'));
		try {
			const serverRoot = wrapper ? join(root, wrapper) : root;
			mkdirSync(join(serverRoot, 'worlds', 'region'), { recursive: true });
			writeFileSync(join(serverRoot, 'worlds', 'level.dat'), 'world');
			writeFileSync(join(serverRoot, 'worlds', 'region', 'r.0.0.mca'), 'region');
			mkdirSync(join(serverRoot, 'worlds', 'DIM-1'), { recursive: true });
			writeFileSync(join(serverRoot, 'worlds', 'DIM-1', 'r.0.0.mca'), 'nether');
			mkdirSync(join(serverRoot, 'worlds', 'data'), { recursive: true });
			writeFileSync(join(serverRoot, 'worlds', 'data', 'idcounts.dat'), 'nested-data');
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
			expect(readFileSync(join(destination, 'data', 'world', 'DIM-1', 'r.0.0.mca'), 'utf8')).toBe('nether');
			expect(readFileSync(join(destination, 'data', 'world', 'data', 'idcounts.dat'), 'utf8')).toBe('nested-data');
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
}

it('preserves the entire trusted runtime, including launch scripts', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-runtime-'));
	try {
		mkdirSync(join(root, 'Server', 'saves', 'Creative Co-Operation'), { recursive: true });
		mkdirSync(join(root, 'Server', 'mods'), { recursive: true });
		mkdirSync(join(root, 'Server', 'libraries'), { recursive: true });
		mkdirSync(join(root, 'Server', 'config'), { recursive: true });
		writeFileSync(join(root, 'Server', 'saves', 'Creative Co-Operation', 'level.dat'), 'world');
		writeFileSync(join(root, 'Server', 'mods', 'create.jar'), 'mod');
		writeFileSync(join(root, 'Server', 'libraries', 'runtime.jar'), 'library');
		writeFileSync(join(root, 'Server', 'config', 'server.toml'), 'config');
		writeFileSync(join(root, 'Server', 'server.jar'), 'server');
		writeFileSync(join(root, 'Server', 'neoforge-21.1.216-installer.jar'), 'installer');
		writeFileSync(join(root, 'Server', 'server.properties'), 'level-name=saves/Creative Co-Operation\\nserver-ip=\\n');
		writeFileSync(join(root, 'Server', 'start.sh'), 'never execute');
		const archive = join(root, 'runtime.zip');
		execFileSync('zip', ['-qr', archive, 'Server'], { cwd: root });
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		if (!result.ok) throw new Error('expected selected layout');
		const destination = join(root, 'out');
		await extractImportArchive(archive, destination, result.layout, undefined, result.archiveEntries, true);
		expect(result.layout).toMatchObject({ runtimeRootPath: 'Server' });
		expect(result.runtimeHints.customServer?.value).toBe('server.jar');
		expect(result.runtimeHints.loaderVersion?.value).toBe('21.1.216');
		expect(readFileSync(join(destination, 'data', 'saves', 'Creative Co-Operation', 'level.dat'), 'utf8')).toBe('world');
		expect(readFileSync(join(destination, 'data', 'mods', 'create.jar'), 'utf8')).toBe('mod');
		expect(readFileSync(join(destination, 'data', 'libraries', 'runtime.jar'), 'utf8')).toBe('library');
		expect(readFileSync(join(destination, 'data', 'server.properties'), 'utf8')).toContain('level-name=saves/Creative Co-Operation');
		expect(readFileSync(join(destination, 'data', 'start.sh'), 'utf8')).toBe('never execute');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('extracts UTF-8 ZIP names when the process locale is C', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-unicode-'));
	const previousLocale = process.env.LC_ALL;
	const previousLanguage = process.env.LANG;
	try {
		const server = join(root, 'Server');
		const world = join(server, 'saves', 'Creative Co-Operation');
		const resource = join(server, 'config', '§cCreative §9Co-Op §fResources', 'assets');
		mkdirSync(world, { recursive: true });
		mkdirSync(resource, { recursive: true });
		writeFileSync(join(world, 'level.dat'), 'world');
		writeFileSync(join(server, 'server.properties'), 'level-name=saves/Creative Co-Operation\\n');
		writeFileSync(join(server, 'server.jar'), 'jar');
		writeFileSync(join(resource, 'marker.json'), 'unicode');
		const archive = join(root, 'unicode.zip');
		execFileSync('zip', ['-qr', archive, 'Server'], { cwd: root });
		process.env.LC_ALL = 'C';
		process.env.LANG = 'C';
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		if (!result.ok) throw new Error(`expected ready preflight, got ${result.status}`);
		const destination = join(root, 'out');
		await extractImportArchive(archive, destination, result.layout, undefined, result.archiveEntries);
		expect(readFileSync(join(destination, 'data', 'config', '§cCreative §9Co-Op §fResources', 'assets', 'marker.json'), 'utf8')).toBe('unicode');
	} finally {
		if (previousLocale === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = previousLocale;
		if (previousLanguage === undefined) delete process.env.LANG; else process.env.LANG = previousLanguage;
		rmSync(root, { recursive: true, force: true });
	}
});

it('preserves a direct world data/ directory as world data', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-direct-data-'));
	try {
		mkdirSync(join(root, 'data'), { recursive: true });
		writeFileSync(join(root, 'level.dat'), 'overworld');
		writeFileSync(join(root, 'data', 'idcounts.dat'), 'nested-data');
		writeFileSync(join(root, 'server.properties'), 'level-name=world');
		const archive = join(root, 'direct-data.zip');
		execFileSync('zip', ['-qr', archive, 'level.dat', 'data', 'server.properties'], { cwd: root });
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.entries.some((entry) => entry.path === 'data/world/data/idcounts.dat')).toBe(true);
			const destination = join(root, 'out');
			await extractImportArchive(archive, destination, result.layout);
			expect(readFileSync(join(destination, 'data', 'world', 'data', 'idcounts.dat'), 'utf8')).toBe('nested-data');
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('extracts root contents into data', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-root-optional-'));
	try {
		mkdirSync(join(root, 'region'), { recursive: true });
		mkdirSync(join(root, 'config'), { recursive: true });
		writeFileSync(join(root, 'level.dat'), 'world');
		writeFileSync(join(root, 'region', 'r.0.0.mca'), 'region');
		writeFileSync(join(root, 'config', 'settings.txt'), 'settings');
		writeFileSync(join(root, 'ops.json'), 'ops');
		writeFileSync(join(root, 'server.properties'), 'level-name=world');
		writeFileSync(join(root, 'start.sh'), 'never execute');
		const archive = join(root, 'root-optional.zip');
		execFileSync('zip', ['-qr', archive, 'level.dat', 'region', 'config', 'ops.json', 'server.properties', 'start.sh'], { cwd: root });
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.entries.some((entry) => entry.path === 'data/config/settings.txt')).toBe(true);
			expect(result.entries.some((entry) => entry.path === 'data/ops.json')).toBe(true);
			expect(result.entries.some((entry) => entry.path.endsWith('server.properties'))).toBe(true);
			const destination = join(root, 'out');
			await extractImportArchive(archive, destination, result.layout);
			expect(readFileSync(join(destination, 'data', 'world', 'level.dat'), 'utf8')).toBe('world');
			expect(readFileSync(join(destination, 'data', 'world', 'region', 'r.0.0.mca'), 'utf8')).toBe('region');
			expect(readFileSync(join(destination, 'data', 'config', 'settings.txt'), 'utf8')).toBe('settings');
			expect(readFileSync(join(destination, 'data', 'ops.json'), 'utf8')).toBe('ops');
			expect(readFileSync(join(destination, 'data', 'server.properties'), 'utf8')).toContain('level-name=world');
			expect(readFileSync(join(destination, 'data', 'start.sh'), 'utf8')).toBe('never execute');
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('preserves named world roots inside worlds/', async () => {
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
		expect(readFileSync(join(destination, 'data', 'world', 'level.dat'), 'utf8')).toBe('overworld');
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
			expect(() => readFileSync(join(destination, 'data', 'start;touch-PWNED.sh'))).not.toThrow();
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

it('uses verified ZIP expansion instead of the worst-case ratio for disk checks', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-zip-space-'));
	try {
		mkdirSync(join(root, 'data', 'world'), { recursive: true });
		writeFileSync(join(root, 'data', 'world', 'level.dat'), 'world');
		const archive = join(root, 'space.zip');
		execFileSync('zip', ['-qr', archive, 'data'], { cwd: root });
		const result = await preflightImportArchive({
			archivePath: archive,
			diskRoot: root,
			limits: { maxCompressionRatio: 1_000_000_000_000, maxExpandedBytes: 1_000_000_000_000_000 }
		});
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.requiredBytes).toBeLessThan(100 * 1024 ** 2);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

for (const format of ['tar', 'tar.zst'] as const) {
	it(`sizes ${format} disk checks from verified headers, not the worst-case ratio, without scratch copies`, async () => {
		const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-tar-space-'));
		try {
			mkdirSync(join(root, 'data', 'world'), { recursive: true });
			writeFileSync(join(root, 'data', 'world', 'level.dat'), 'world');
			const tar = join(root, 'space.tar');
			execFileSync('tar', ['-cf', tar, '-C', root, '--format=ustar', 'data']);
			const archive = format === 'tar' ? tar : join(root, 'space.tar.zst');
			if (format === 'tar.zst') execFileSync('zstd', ['-q', '-f', '-o', archive, '--', tar]);
			const before = readdirSync(root).sort();
			// The old upfront ratio ceiling (min(maxExpanded, size * ratio)) would demand more space than any disk has.
			const result = await preflightImportArchive({
				archivePath: archive,
				diskRoot: root,
				reservedBytes: 1_000_000_000_000_000,
				limits: { maxCompressionRatio: 1_000_000_000_000, maxExpandedBytes: 1_000_000_000_000_000 }
			});
			expect(result.ok).toBe(true);
			if (result.ok) expect(result.requiredBytes).toBeLessThan(100 * 1024 ** 2);
			expect(readdirSync(root).sort()).toEqual(before);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
}

it('still rejects zstd bombs over the expansion ratio or expanded-size limit', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-zstd-bomb-'));
	try {
		mkdirSync(join(root, 'data', 'world'), { recursive: true });
		writeFileSync(join(root, 'data', 'world', 'level.dat'), Buffer.alloc(8 * 1024 * 1024));
		const tar = join(root, 'bomb.tar');
		execFileSync('tar', ['-cf', tar, '-C', root, '--format=ustar', 'data']);
		const archive = join(root, 'bomb.tar.zst');
		execFileSync('zstd', ['-q', '-19', '-f', '-o', archive, '--', tar]);
		await expect(preflightImportArchive({ archivePath: archive, diskRoot: root, limits: { maxCompressionRatio: 50 } })).rejects.toMatchObject({ code: 'IMPORT_ARCHIVE_INVALID' });
		await expect(preflightImportArchive({ archivePath: archive, diskRoot: root, limits: { maxExpandedBytes: 1024 * 1024 } })).rejects.toMatchObject({ code: 'IMPORT_ARCHIVE_INVALID' });
		expect(readdirSync(root).sort()).toEqual(['bomb.tar', 'bomb.tar.zst', 'data']);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('bounds ZIP output even when central-directory sizes are forged', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-zip-quota-'));
	try {
		mkdirSync(join(root, 'data', 'world'), { recursive: true });
		writeFileSync(join(root, 'data', 'world', 'level.dat'), Buffer.alloc(1024 * 1024, 7));
		const archive = join(root, 'forged-size.zip');
		execFileSync('zip', ['-qr', archive, 'data'], { cwd: root });
		const bytes = readFileSync(archive);
		const centralSignature = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
		let centralOffset = -1;
		for (let offset = bytes.indexOf(centralSignature); offset >= 0; offset = bytes.indexOf(centralSignature, offset + 1)) {
			const nameLength = bytes.readUInt16LE(offset + 28);
			if (bytes.subarray(offset + 46, offset + 46 + nameLength).toString() === 'data/world/level.dat') { centralOffset = offset; break; }
		}
		expect(centralOffset).toBeGreaterThanOrEqual(0);
		bytes.writeUInt32LE(1, centralOffset + 24);
		writeFileSync(archive, bytes);
		const result = await preflightImportArchive({ archivePath: archive, diskRoot: root });
		if (!result.ok) throw new Error('expected canonical preflight');
		await expect(extractImportArchive(archive, join(root, 'out'), result.layout, undefined, result.archiveEntries)).rejects.toMatchObject({ code: 'IMPORT_ARCHIVE_INVALID' });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('rejects regular-file ancestors before layout discovery', async () => {
	const root = mkdtempSync(join(tmpdir(), 'worldweaver-import-file-ancestor-'));
	try {
		mkdirSync(join(root, 'server'), { recursive: true });
		writeFileSync(join(root, 'server', 'worlds'), 'not a directory');
		const archive = join(root, 'file-ancestor.zip');
		execFileSync('zip', ['-q', archive, 'server/worlds'], { cwd: root });
		rmSync(join(root, 'server', 'worlds'));
		mkdirSync(join(root, 'server', 'worlds'), { recursive: true });
		writeFileSync(join(root, 'server', 'worlds', 'level.dat'), 'world');
		execFileSync('zip', ['-q', archive, 'server/worlds/level.dat'], { cwd: root });
		await expect(preflightImportArchive({ archivePath: archive, diskRoot: root })).rejects.toMatchObject({ code: 'IMPORT_ARCHIVE_INVALID' });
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

it('preserves runtime files from canonical and legacy layouts', async () => {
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
		expect(result.entries.some((entry) => entry.path.includes('mods'))).toBe(true);
		expect(result.entries.some((entry) => entry.path.endsWith('.jar'))).toBe(true);
		expect(result.entries.some((entry) => entry.path.endsWith('server.properties'))).toBe(true);
		const destination = join(root, 'out');
		await extractImportArchive(archive, destination, result.layout);
		expect(readFileSync(join(destination, 'data', 'world', 'mods', 'bad.jar'), 'utf8')).toBe('jar');
		expect(readFileSync(join(destination, 'data', 'world', 'server.properties'), 'utf8')).toBe('secret');
		expect(readFileSync(join(destination, 'data', 'world', 'level.dat'), 'utf8')).toBe('world');
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('preserves server files from a direct worlds container', async () => {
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
		expect(readFileSync(join(destination, 'data', 'world', 'eula.txt'), 'utf8')).toBe('eula');
		expect(readFileSync(join(destination, 'data', 'world', 'mods', 'bad.jar'), 'utf8')).toBe('jar');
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
