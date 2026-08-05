import { describe, it, expect } from 'bun:test';
import { VanillaDriver } from '../../../src/lib/server/drivers/minecraft-vanilla';
import type { CreateShardContext } from '../../../src/lib/server/contracts/server-driver';

const driver = VanillaDriver;
const context: CreateShardContext = {
	shardRoot: '/srv/worldweaver/shards/minecraft/my-world'
};

describe('VanillaDriver', () => {
	it('has the vanilla identity', () => {
		expect(driver.id).toBe('minecraft.vanilla');
		expect(driver.displayName).toBe('Minecraft Vanilla');
	});

	it('accepts valid input', () => {
		const input = driver.parseCreateInput({
			displayName: 'My World',
			slug: 'my-world',
			minecraftVersion: '1.21.1',
			memoryMb: 2048,
			cpuLimit: 2,
			port: 0,
			onlineMode: true,
			whitelistEnabled: false
		});
		expect(input.displayName).toBe('My World');
		expect(input.minecraftVersion).toBe('1.21.1');
	});

	it('rejects invalid slug', () => {
		expect(() =>
			driver.parseCreateInput({
				displayName: 'Bad',
				slug: 'BAD_SLUG',
				minecraftVersion: '1.21'
			})
		).toThrow();
	});

	it('creates a manifest with the vanilla driver id', () => {
		const input = driver.parseCreateInput({
			displayName: 'My World',
			slug: 'my-world',
			minecraftVersion: '1.21.1',
			port: 25566
		});
		const manifest = driver.createManifest(input, context);
		expect(manifest.driver).toBe('minecraft.vanilla');
		expect(manifest.runtime.ports[0].hostPort).toBe(25566);
		expect(manifest.runtime.ports[0].containerPort).toBe(25565);
	});

	it('deploys with TYPE=VANILLA and RCON enabled in legacy transport', () => {
		const original = process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
		process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'legacy';
		try {
			const input = driver.parseCreateInput({
				displayName: 'My World',
				slug: 'my-world',
				minecraftVersion: '1.21.1'
			});
			const manifest = driver.createManifest(input, context);
			const spec = driver.createDeployment(manifest, { rconPassword: 'secret' });
			expect(spec.environment.TYPE).toBe('VANILLA');
			expect(spec.environment.INIT_MEMORY).toBe('2048M');
			expect(spec.environment.MAX_MEMORY).toBe('4096M');
			expect(spec.environment.INIT_MEMORY).not.toBe(spec.environment.MAX_MEMORY);
			expect(spec.environment.ENABLE_RCON).toBe('true');
			expect(spec.environment.RCON_PASSWORD).toBe('secret');
		} finally {
			if (original === undefined) delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
			else process.env.WORLDWEAVER_TERMINAL_TRANSPORT = original;
		}
	});

	it('graceful stop and backup behave like paper', async () => {
		const input = driver.parseCreateInput({
			displayName: 'My World',
			slug: 'my-world',
			minecraftVersion: '1.21.1'
		});
		const manifest = driver.createManifest(input, context);
		expect(driver.gracefulStopCommand(manifest)).toBe('stop');
		const backup = await driver.prepareBackup(manifest, {} as any);
		expect(backup.ok).toBe(true);
		expect(backup.saveCommands).toEqual(['save-all', 'save-off']);
	});
});
