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
	loader: 'fabric',
	memoryMb: 4096,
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

	it('accepts valid input', () => {
		const input = driver.parseCreateInput(VALID_INPUT);
		expect(input.modpackProjectId).toBe('abc123');
		expect(input.modpackVersionId).toBe('ver-xyz');
		expect(input.loader).toBe('fabric');
	});

	it('rejects missing version ID', () => {
		expect(() =>
			driver.parseCreateInput({ ...VALID_INPUT, modpackVersionId: '' })
		).toThrow();
	});

	it('rejects unknown loader', () => {
		expect(() =>
			driver.parseCreateInput({ ...VALID_INPUT, loader: 'spigot' })
		).toThrow();
	});

	it('persists exact IDs in the manifest game block', () => {
		const input = driver.parseCreateInput(VALID_INPUT);
		const manifest = driver.createManifest(input, context);
		expect(manifest.driver).toBe('minecraft.modrinth');
		expect(manifest.game.modpackProjectId).toBe('abc123');
		expect(manifest.game.modpackVersionId).toBe('ver-xyz');
		expect(manifest.game.loader).toBe('fabric');
		expect(manifest.game.version).toBe('1.21.1');
	});

	it('deploys with the verified MODRINTH env contract', () => {
		const input = driver.parseCreateInput(VALID_INPUT);
		const manifest = driver.createManifest(input, context);
		const spec = driver.createDeployment(manifest, { rconPassword: 'secret' });
		expect(spec.environment.TYPE).toBe('MODRINTH');
		expect(spec.environment.MODRINTH_MODPACK).toBe('abc123');
		expect(spec.environment.MODRINTH_VERSION).toBe('ver-xyz');
		expect(spec.environment.MODRINTH_LOADER).toBe('fabric');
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

	it('graceful stop and backup behave like the other Minecraft variants', async () => {
		const input = driver.parseCreateInput(VALID_INPUT);
		const manifest = driver.createManifest(input, context);
		expect(driver.gracefulStopCommand(manifest)).toBe('stop');
		const backup = await driver.prepareBackup(manifest, {} as any);
		expect(backup.ok).toBe(true);
	});
});
