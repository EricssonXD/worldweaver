import { describe, expect, it } from 'bun:test';
import { rmSync } from 'node:fs';
import { curseforgeApiKeyPath, writeCurseforgeApiKey } from '../../../src/lib/server/adapters/filesystem/curseforge-secret';
import { CurseForgeDriver, FtbDriver } from '../../../src/lib/server/drivers/minecraft-mod-platform';

const base = { displayName: 'Pack', slug: 'pack', memoryMb: 8192, cpuLimit: 2, port: 0, onlineMode: true, whitelistEnabled: false };

describe('mod platform drivers', () => {
	it('deploys CurseForge with slug, optional file, and secret file', () => {
		const oldRoot = process.env.WORLDWEAVER_ROOT;
		const root = `/tmp/worldweaver-test-driver-${process.pid}`;
		process.env.WORLDWEAVER_ROOT = root;
		rmSync(root, { recursive: true, force: true });
		writeCurseforgeApiKey(root, 'test-key');
		try {
			const input = CurseForgeDriver.parseCreateInput({ ...base, curseforgeSlug: 'atm8', curseforgeFileId: '123' });
			const manifest = CurseForgeDriver.createManifest(input, { shardRoot: '/tmp/pack' });
			const spec = CurseForgeDriver.createDeployment(manifest, { rconPassword: 'pw' });
			const env = spec.environment;
			expect(env.TYPE).toBe('AUTO_CURSEFORGE');
			expect(env.INIT_MEMORY).toBe('4096M');
			expect(env.MAX_MEMORY).toBe('8192M');
			expect(env.MEMORY).toBeUndefined();
			expect(env.CF_SLUG).toBe('atm8');
			expect(env.CF_FILE_ID).toBe('123');
			expect(env.CF_API_KEY).toBeUndefined();
			expect(env.CF_IGNORE_MISSING_FILES).toBeUndefined();
			manifest.game.disabledMods = ['mods/a.jar', 'mods/b.jar'];
			expect(CurseForgeDriver.createDeployment(manifest, { rconPassword: 'pw' }).environment.CF_IGNORE_MISSING_FILES).toBe('mods/a.jar,mods/b.jar');
			expect(spec.secretFiles?.curseforgeApiKey).toBe(curseforgeApiKeyPath(root));
		} finally {
			rmSync(root, { recursive: true, force: true });
			if (oldRoot === undefined) delete process.env.WORLDWEAVER_ROOT;
			else process.env.WORLDWEAVER_ROOT = oldRoot;
		}
	});

	it('deploys FTB with the documented FTBA variables', () => {
		const input = FtbDriver.parseCreateInput({ ...base, ftbModpackId: '31', ftbVersionId: '42' });
		const manifest = FtbDriver.createManifest(input, { shardRoot: '/tmp/pack' });
		const env = FtbDriver.createDeployment(manifest, { rconPassword: 'pw' }).environment;
		expect(env.TYPE).toBe('FTBA');
		expect(env.FTB_MODPACK_ID).toBe('31');
		expect(env.FTB_MODPACK_VERSION_ID).toBe('42');
		expect(env.VERSION).toBeUndefined();
	});

	it('names CurseForge and FTB containers after the shard UUID, not the slug', () => {
		for (const manifest of [
			CurseForgeDriver.createManifest(CurseForgeDriver.parseCreateInput({ ...base, curseforgeSlug: 'atm8' }), { shardRoot: '/tmp/pack' }),
			FtbDriver.createManifest(FtbDriver.parseCreateInput({ ...base, ftbModpackId: '31' }), { shardRoot: '/tmp/pack' })
		]) {
			expect(manifest.id).toMatch(/^[0-9a-f-]{36}$/);
			expect(manifest.runtime.containerName).toBe(`ww-${manifest.id}`);
			expect(manifest.runtime.projectName).toBe(`ww-${manifest.id}`);
		}
	});

	it('requires the platform-specific pack identifier', () => {
		expect(() => CurseForgeDriver.parseCreateInput(base)).toThrow();
		expect(() => FtbDriver.parseCreateInput(base)).toThrow();
	});
});
