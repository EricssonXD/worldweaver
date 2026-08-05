import { afterEach, describe, it, expect } from 'bun:test';
import { PaperDriver } from '../../../src/lib/server/drivers/minecraft-paper';
import { WorldweaverError } from '../../../src/lib/server/core/errors';
import type { CreateShardContext } from '../../../src/lib/server/contracts/server-driver';

const driver = PaperDriver;
const context: CreateShardContext = {
	shardRoot: '/srv/worldweaver/shards/minecraft/my-world'
};
const originalTransport = process.env.WORLDWEAVER_TERMINAL_TRANSPORT;

afterEach(() => {
	if (originalTransport === undefined) delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
	else process.env.WORLDWEAVER_TERMINAL_TRANSPORT = originalTransport;
});

describe('PaperDriver.parseCreateInput', () => {
	it('accepts valid input', () => {
		const input = driver.parseCreateInput({
			displayName: '  My Survival World  ',
			slug: 'my-survival',
			minecraftVersion: '1.21.1',
			memoryMb: 2048,
			cpuLimit: 2,
			port: 0,
			onlineMode: true,
			whitelistEnabled: false
		});
		expect(input.displayName).toBe('My Survival World');
		expect(input.slug).toBe('my-survival');
		expect(input.minecraftVersion).toBe('1.21.1');
		expect(input.memoryMb).toBe(2048);
		expect(input.port).toBe(0);
	});

	it('rejects non-object', () => {
		expect(() => driver.parseCreateInput('string')).toThrow(WorldweaverError);
	});

	it('rejects null', () => {
		expect(() => driver.parseCreateInput(null)).toThrow(WorldweaverError);
	});

	it('rejects missing displayName', () => {
		expect(() => driver.parseCreateInput({ slug: 'test', minecraftVersion: '1.21' })).toThrow(WorldweaverError);
	});

	it('rejects missing slug', () => {
		expect(() => driver.parseCreateInput({ displayName: 'Test', minecraftVersion: '1.21' })).toThrow(WorldweaverError);
	});

	it('rejects missing minecraftVersion', () => {
		expect(() => driver.parseCreateInput({ displayName: 'Test', slug: 'test' })).toThrow(WorldweaverError);
	});

	it('rejects invalid memoryMb', () => {
		expect(() =>
			driver.parseCreateInput({
				displayName: 'Test',
				slug: 'test',
				minecraftVersion: '1.21',
				memoryMb: 50
			})
		).toThrow(WorldweaverError);
	});

	it('rejects invalid slug', () => {
		expect(() =>
			driver.parseCreateInput({
				displayName: 'Test',
				slug: 'BAD SLUG!',
				minecraftVersion: '1.21'
			})
		).toThrow(WorldweaverError);
	});

	it('provides defaults for optional fields', () => {
		const input = driver.parseCreateInput({
			displayName: 'Test',
			slug: 'test',
			minecraftVersion: '1.21'
		});
		expect(input.memoryMb).toBe(4096);
		expect(input.cpuLimit).toBe(2);
		expect(input.port).toBe(0);
		expect(input.onlineMode).toBe(true);
		expect(input.whitelistEnabled).toBe(false);
	});
});

describe('PaperDriver.createManifest', () => {
	it('produces a valid manifest', () => {
		const input = driver.parseCreateInput({
			displayName: 'My World',
			slug: 'my-world',
			minecraftVersion: '1.21.1',
			memoryMb: 2048,
			cpuLimit: 2
		});

		const manifest = driver.createManifest(input, context);

		expect(manifest.schemaVersion).toBe(1);
		expect(manifest.slug).toBe('my-world');
		expect(manifest.displayName).toBe('My World');
		expect(manifest.driver).toBe('minecraft.paper');
		expect(manifest.runtime.image).toBe('itzg/minecraft-server:java21');
		expect(manifest.runtime.javaVersion).toBe('auto');
		expect(manifest.runtime.resources.memoryMb).toBe(2048);
		expect(manifest.runtime.resources.cpuLimit).toBe(2);
		expect(manifest.runtime.ports).toHaveLength(1);
		expect(manifest.runtime.ports[0].containerPort).toBe(25565);
		expect(manifest.runtime.ports[0].protocol).toBe('tcp');
		expect(manifest.game.version).toBe('1.21.1');
	});

	it('uses the provided port when not auto (port !== 0)', () => {
		const input = driver.parseCreateInput({
			displayName: 'Test',
			slug: 'test',
			minecraftVersion: '1.21',
			port: 30000
		});
		const manifest = driver.createManifest(input, context);
		expect(manifest.runtime.ports[0].hostPort).toBe(30000);
	});

	it('leaves hostPort as 0 for auto allocation', () => {
		const input = driver.parseCreateInput({
			displayName: 'Test',
			slug: 'test',
			minecraftVersion: '1.21',
			port: 0
		});
		const manifest = driver.createManifest(input, context);
		expect(manifest.runtime.ports[0].hostPort).toBe(0);
	});

	it('generates id, projectName, and containerName', () => {
		const input = driver.parseCreateInput({
			displayName: 'Test',
			slug: 'test',
			minecraftVersion: '1.21'
		});
		const manifest = driver.createManifest(input, context);
		expect(manifest.id).toBeTruthy();
		expect(manifest.runtime.projectName).toBe(`ww-${manifest.id}`);
		expect(manifest.runtime.containerName).toBe(`ww-${manifest.id}`);
	});

	it('sets createdAt as ISO string', () => {
		const input = driver.parseCreateInput({
			displayName: 'Test',
			slug: 'test',
			minecraftVersion: '1.21'
		});
		const manifest = driver.createManifest(input, context);
		expect(() => new Date(manifest.createdAt)).not.toThrow();
		expect(new Date(manifest.createdAt).toISOString()).toBe(manifest.createdAt);
	});
});

describe('PaperDriver.createDeployment', () => {
	it('omits RCON environment in PTY mode', () => {
		process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'pty';
		const input = driver.parseCreateInput({ displayName: 'My World', slug: 'my-world', minecraftVersion: '1.21.1' });
		const spec = driver.createDeployment(driver.createManifest(input, context), { rconPassword: 'test-rcon-pw' });

		expect(spec.environment.ENABLE_RCON).toBe('false');
		expect(spec.environment.RCON_PASSWORD).toBeUndefined();
	});

	it('produces a valid deployment spec', () => {
		process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'legacy';
		const input = driver.parseCreateInput({
			displayName: 'My World',
			slug: 'my-world',
			minecraftVersion: '1.21.1',
			memoryMb: 4096,
			initMemoryMb: 3072,
			cpuLimit: 4
		});
		const manifest = driver.createManifest(input, context);
		const spec = driver.createDeployment(manifest, { rconPassword: 'test-rcon-pw' });

		expect(spec.image).toBe('itzg/minecraft-server:java21');
		expect(spec.containerDataPath).toBe('/data');
		expect(spec.environment.EULA).toBe('TRUE');
		expect(spec.environment.TYPE).toBe('PAPER');
		expect(spec.environment.INIT_MEMORY).toBe('3072M');
		expect(spec.environment.MAX_MEMORY).toBe('4096M');
		expect(spec.environment.MEMORY).toBeUndefined();
		expect(spec.environment.VERSION).toBe('1.21.1');
		expect(spec.environment.ENABLE_RCON).toBe('true');
		expect(spec.environment.RCON_PASSWORD).toBe('test-rcon-pw');
		expect(spec.resources.memoryMb).toBe(4096);
		expect(spec.resources.cpuLimit).toBe(4);
		expect(spec.ports).toHaveLength(1);
		expect(spec.stopGracePeriodSeconds).toBe(30);
		expect(spec.readiness.type).toBe('tcp');
		expect(spec.readiness.port).toBe(25565);
	});

	it('includes ONLINE_MODE in env when enabled', () => {
		const input = driver.parseCreateInput({
			displayName: 'Test',
			slug: 'test',
			minecraftVersion: '1.21',
			onlineMode: true
		});
		const manifest = driver.createManifest(input, context);
		const spec = driver.createDeployment(manifest, { rconPassword: 'pw' });
		expect(spec.environment.ONLINE_MODE).toBe('TRUE');
	});

	it('sets whitelist env', () => {
		const input = driver.parseCreateInput({
			displayName: 'Test',
			slug: 'test',
			minecraftVersion: '1.21',
			whitelistEnabled: true
		});
		const manifest = driver.createManifest(input, context);
		const spec = driver.createDeployment(manifest, { rconPassword: 'pw' });
		expect(spec.environment.ENABLE_WHITELIST).toBe('true');
	});
});

describe('PaperDriver.gracefulStopCommand', () => {
	it('returns RCON stop command', () => {
		const input = driver.parseCreateInput({
			displayName: 'Test',
			slug: 'test',
			minecraftVersion: '1.21'
		});
		const manifest = driver.createManifest(input, context);
		expect(driver.gracefulStopCommand(manifest)).toBe('stop');
	});
});

describe('PaperDriver.prepareBackup', () => {
	it('returns save commands and no stop needed', async () => {
		const result = await driver.prepareBackup({} as any, {} as any);
		expect(result.ok).toBe(true);
		expect(result.saveCommands).toEqual(['save-all', 'save-off']);
		expect(result.needsStop).toBe(false);
	});
});

describe('PaperDriver.display info', () => {
	it('has correct id and displayName', () => {
		expect(driver.id).toBe('minecraft.paper');
		expect(driver.displayName).toBe('Minecraft Paper');
	});
});
