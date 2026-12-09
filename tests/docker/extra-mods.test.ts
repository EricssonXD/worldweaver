import { describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXTRA_MODS_COPY_MANIFEST, EXTRA_MODS_DIRECTORY } from '../../src/lib/server/core/extra-mods';
import { modJar } from '../helpers/mod-jar';
import { removeExtraMod } from '../../src/lib/server/adapters/filesystem/extra-mods';
import type { ShardManifestV1 } from '../../src/lib/server/core/shard';

describe.skipIf(process.env.RUN_DOCKER_TESTS !== '1')('itzg extra mods copy contract', () => {
	it('leaves remaining extras and pack mods loadable after verified cleanup', () => {
		const root = mkdtempSync(join(tmpdir(), 'worldweaver-test-extras-docker-'));
		const extras = join(root, EXTRA_MODS_DIRECTORY);
		const mods = join(root, 'mods');
		const sync = () => {
			const result = Bun.spawnSync(['docker', 'run', '--rm', '--pull=never', '--network=none',
				'--entrypoint', 'mc-image-helper', '-v', `${root}:/data`, '-v', `${extras}:/extras:ro`,
				'itzg/minecraft-server:latest', 'mcopy', '--glob=*.jar', '--scope=var-list', '--to=/data/mods', '/extras']);
			if (result.exitCode) throw new Error(result.stderr.toString());
		};
		try {
			mkdirSync(extras);
			mkdirSync(mods);
			const packJar = modJar('pack');
			const staged = { 'extra.jar': modJar('extra'), 'second.jar': modJar('second') };
			const manifest = { driver: 'minecraft.modrinth', runtime: { image: 'itzg/minecraft-server:latest' }, game: { modpackProjectId: 'packP', modpackVersionId: 'packA' } } as ShardManifestV1;
			writeFileSync(join(root, '.modrinth-modpack-manifest.json'), JSON.stringify({ versionId: 'packA', files: ['mods/pack.jar'], dependencies: { minecraft: '1.20.1', 'fabric-loader': '0.15.0' } }));
			writeFileSync(join(mods, 'pack.jar'), packJar);
			for (const [name, jar] of Object.entries(staged)) writeFileSync(join(extras, name), jar);
			sync();
			const tracker = join(mods, EXTRA_MODS_COPY_MANIFEST);
			expect(readFileSync(join(mods, 'extra.jar'))).toEqual(staged['extra.jar']);
			expect(JSON.parse(readFileSync(tracker, 'utf8')).files.sort()).toEqual(['extra.jar', 'second.jar']);
			removeExtraMod(root, manifest, 'extra.jar');
			expect(JSON.parse(readFileSync(tracker, 'utf8')).files).toEqual(['second.jar']);
			sync();
			expect(existsSync(join(mods, 'extra.jar'))).toBe(false);
			expect(readFileSync(join(mods, 'second.jar'))).toEqual(staged['second.jar']);
			removeExtraMod(root, manifest, 'second.jar');
			sync();
			expect(existsSync(join(mods, 'second.jar'))).toBe(false);
			expect(existsSync(tracker)).toBe(false);
			expect(readFileSync(join(mods, 'pack.jar'))).toEqual(packJar);
		} finally { rmSync(root, { recursive: true, force: true }); }
	}, 30_000);
});
