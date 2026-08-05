import { describe, expect, it } from 'bun:test';
import { CurseForgeDriver, FtbDriver } from '../../../src/lib/server/drivers/minecraft-mod-platform';

const base = { displayName: 'Pack', slug: 'pack', memoryMb: 8192, cpuLimit: 2, port: 0, onlineMode: true, whitelistEnabled: false };

describe('mod platform drivers', () => {
	it('deploys CurseForge with slug, optional file, and API key', () => {
		const old = process.env.CF_API_KEY;
		process.env.CF_API_KEY = 'test-key';
		try {
			const input = CurseForgeDriver.parseCreateInput({ ...base, curseforgeSlug: 'atm8', curseforgeFileId: '123' });
			const manifest = CurseForgeDriver.createManifest(input, { shardRoot: '/tmp/pack' });
			const env = CurseForgeDriver.createDeployment(manifest, { rconPassword: 'pw' }).environment;
			expect(env.TYPE).toBe('AUTO_CURSEFORGE');
			expect(env.INIT_MEMORY).toBe('4096M');
			expect(env.MAX_MEMORY).toBe('8192M');
			expect(env.MEMORY).toBeUndefined();
			expect(env.CF_SLUG).toBe('atm8');
			expect(env.CF_FILE_ID).toBe('123');
			expect(env.CF_API_KEY).toBe('test-key');
		} finally {
			if (old === undefined) delete process.env.CF_API_KEY;
			else process.env.CF_API_KEY = old;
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

	it('requires the platform-specific pack identifier', () => {
		expect(() => CurseForgeDriver.parseCreateInput(base)).toThrow();
		expect(() => FtbDriver.parseCreateInput(base)).toThrow();
	});
});
