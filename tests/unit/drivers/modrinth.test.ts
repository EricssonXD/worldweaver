import { describe, it, expect } from 'bun:test';
import { ModrinthDriver } from '../../../src/lib/server/drivers/minecraft-modrinth';
import type { CreateShardContext } from '../../../src/lib/server/contracts/server-driver';

const driver = ModrinthDriver;
const context: CreateShardContext = {
	shardRoot: '/srv/worldweaver/shards/minecraft/my-pack'
};

const VALID_INPUT = {
	displayName: 'My Pack',
	slug: 'my-pack',
	modpackProjectId: 'abc123',
	modpackVersionId: 'ver-xyz',
	minecraftVersion: '1.21.1',
	memoryMb: 8192,
	cpuLimit: 2,
	port: 0,
	onlineMode: true,
	whitelistEnabled: false
};

describe('ModrinthDriver', () => {
	it('has the modrinth identity', () => {
		expect(driver.id).toBe('minecraft.modrinth');
		expect(driver.displayName).toBe('Minecraft Modrinth');
	});

	it('defaults modpacks to 8 GB when memory is omitted', () => {
		const input = driver.parseCreateInput({ ...VALID_INPUT, memoryMb: undefined });
		expect(input.memoryMb).toBe(8192);
	});

	it('accepts a custom initial memory value', () => {
		const input = driver.parseCreateInput({ ...VALID_INPUT, initMemoryMb: 5120 });
		const manifest = driver.createManifest(input, context);
		const spec = driver.createDeployment(manifest, { rconPassword: 'secret' });
		expect(input.initMemoryMb).toBe(5120);
		expect(manifest.runtime.resources.initMemoryMb).toBe(5120);
		expect(spec.environment.INIT_MEMORY).toBe('5120M');
		expect(spec.environment.MAX_MEMORY).toBe('8192M');
	});

	it('accepts valid input', () => {
		const input = driver.parseCreateInput(VALID_INPUT);
		expect(input.modpackProjectId).toBe('abc123');
		expect(input.modpackVersionId).toBe('ver-xyz');
	});

	it('rejects missing version ID', () => {
		expect(() =>
			driver.parseCreateInput({ ...VALID_INPUT, modpackVersionId: '' })
		).toThrow();
	});

	it('ignores loader input (the image installs the pack-declared loader)', () => {
		// Any loader value — including neoforge — is accepted; the image never
		// consults it when MODRINTH_VERSION pins the exact version.
		const input = driver.parseCreateInput({ ...VALID_INPUT, loader: 'neoforge' });
		expect(input.modpackVersionId).toBe('ver-xyz');
	});

	it('persists exact IDs in the manifest game block', () => {
		const input = driver.parseCreateInput(VALID_INPUT);
		const manifest = driver.createManifest(input, context);
		expect(manifest.driver).toBe('minecraft.modrinth');
		expect(manifest.game.modpackProjectId).toBe('abc123');
		expect(manifest.game.modpackVersionId).toBe('ver-xyz');
		expect(manifest.game.version).toBe('1.21.1');
	});

	it('deploys with the verified MODRINTH env contract', () => {
		const input = driver.parseCreateInput(VALID_INPUT);
		const manifest = driver.createManifest(input, context);
		const spec = driver.createDeployment(manifest, { rconPassword: 'secret' });
		expect(spec.environment.TYPE).toBe('MODRINTH');
		expect(spec.environment.INIT_MEMORY).toBe('4096M');
		expect(spec.environment.MAX_MEMORY).toBe('8192M');
		expect(spec.environment.MEMORY).toBeUndefined();
		expect(spec.environment.MODRINTH_MODPACK).toBe('abc123');
		expect(spec.environment.MODRINTH_VERSION).toBe('ver-xyz');
		// Loader is not passed: the image installs the loader declared in the mrpack.
		expect(spec.environment.MODRINTH_LOADER).toBeUndefined();
		expect(spec.environment.VERSION).toBe('1.21.1');
		// Modpack install can take minutes — readiness timeout must be generous.
		expect(spec.readiness.timeoutSeconds).toBeGreaterThanOrEqual(600);
	});

	it('deploys MODRINTH_IGNORE_MISSING_FILES from manifest disabledMods', () => {
		const input = driver.parseCreateInput(VALID_INPUT);
		const manifest = driver.createManifest(input, context);
		(manifest.game as Record<string, unknown>).disabledMods = ['mods/notenoughanimations.jar', 'mods/sodium.jar'];
		const spec = driver.createDeployment(manifest, { rconPassword: 'secret' });
		expect(spec.environment.MODRINTH_IGNORE_MISSING_FILES).toBe('mods/notenoughanimations.jar,mods/sodium.jar');
	});

	it('omits MODRINTH_IGNORE_MISSING_FILES when no mods are disabled', () => {
		const input = driver.parseCreateInput(VALID_INPUT);
		const manifest = driver.createManifest(input, context);
		const spec = driver.createDeployment(manifest, { rconPassword: 'secret' });
		expect(spec.environment.MODRINTH_IGNORE_MISSING_FILES).toBeUndefined();
	});

	it('persists validated missing-mod URLs and deploys them as MODS', () => {
		const good = 'https://mediafilez.forgecdn.net/files/5000/123/BalloonBox1.20.1(Forge)vs.1.0.3.jar';
		const input = driver.parseCreateInput({ ...VALID_INPUT, missingModUrls: [good, good, 'https://evil.example.com/x.jar', 'https://edge.forgecdn.net/a/b,c.jar'] });
		const manifest = driver.createManifest(input, context);
		expect(manifest.game.missingModUrls).toEqual([good]);
		expect(driver.createDeployment(manifest, { rconPassword: 's' }).environment.MODS).toBe(good);
		// A tampered manifest is re-validated at deploy time.
		(manifest.game as Record<string, unknown>).missingModUrls = ['https://evil.example.com/x.jar'];
		expect(driver.createDeployment(manifest, { rconPassword: 's' }).environment.MODS).toBeUndefined();
	});

	it('omits missingModUrls and MODS when there are none', () => {
		const manifest = driver.createManifest(driver.parseCreateInput(VALID_INPUT), context);
		expect(manifest.game.missingModUrls).toBeUndefined();
		expect(driver.createDeployment(manifest, { rconPassword: 's' }).environment.MODS).toBeUndefined();
	});

	it('emits both installer exclusion settings for excluded client mods and validates them', () => {
		const manifest = driver.createManifest(driver.parseCreateInput(VALID_INPUT), context);
		const url = 'https://edge.forgecdn.net/files/1/2/renderjs-1.0.jar';
		manifest.game.missingModUrls = [url, 'https://edge.forgecdn.net/files/1/2/keep-1.0.jar'];
		manifest.game.excludedClientMods = ['controllable-forge-1.20.1-0.21.9.jar', 'renderjs-1.0.jar', 'bad,name.jar', 'sp ace.jar', '../x.jar'];
		const env = driver.createDeployment(manifest, { rconPassword: 's' }).environment;
		expect(env.MODRINTH_OVERRIDES_EXCLUSIONS).toBe('mods/controllable-forge-1.20.1-0.21.9.jar,mods/renderjs-1.0.jar');
		expect(env.MODRINTH_EXCLUDE_FILES).toBe('controllable-forge-1.20.1-0.21.9.jar,renderjs-1.0.jar');
		expect(env.MODS).toBe('https://edge.forgecdn.net/files/1/2/keep-1.0.jar');
		delete manifest.game.excludedClientMods;
		expect(driver.createDeployment(manifest, { rconPassword: 's' }).environment.MODRINTH_EXCLUDE_FILES).toBeUndefined();
	});

	it('graceful stop and backup behave like the other Minecraft variants', async () => {
		const input = driver.parseCreateInput(VALID_INPUT);
		const manifest = driver.createManifest(input, context);
		expect(driver.gracefulStopCommand(manifest)).toBe('stop');
		const backup = await driver.prepareBackup(manifest, {} as any);
		expect(backup.ok).toBe(true);
	});
});
