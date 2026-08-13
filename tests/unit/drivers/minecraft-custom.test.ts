import { afterEach, describe, expect, it } from 'bun:test';
import { CustomDriver } from '../../../src/lib/server/drivers/minecraft-custom';

const originalTransport = process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
afterEach(() => {
	if (originalTransport === undefined) delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
	else process.env.WORLDWEAVER_TERMINAL_TRANSPORT = originalTransport;
});

describe('custom Minecraft driver', () => {
	it('uses TYPE=CUSTOM without a VERSION pin', () => {
		process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'legacy';
		const input = CustomDriver.parseCreateInput({ displayName: 'Imported', slug: 'imported', customServer: 'server.jar', javaVersion: 'auto' });
		const manifest = CustomDriver.createManifest(input, { shardRoot: '/tmp/worldweaver-custom' });
		const deployment = CustomDriver.createDeployment(manifest, { rconPassword: 'secret' });

		expect(manifest.driver).toBe('minecraft.custom');
		expect(deployment.environment.TYPE).toBe('CUSTOM');
		expect(deployment.environment.CUSTOM_SERVER).toBe('server.jar');
		expect(deployment.environment).not.toHaveProperty('VERSION');
	});

	it('rejects missing, unsafe, or non-JAR custom server paths', () => {
		expect(() => CustomDriver.parseCreateInput({ displayName: 'Imported', slug: 'imported', customServer: '' })).toThrow(/custom JAR/i);
		expect(() => CustomDriver.parseCreateInput({ displayName: 'Imported', slug: 'imported', customServer: '../server.jar' })).toThrow(/custom JAR/i);
		expect(() => CustomDriver.parseCreateInput({ displayName: 'Imported', slug: 'imported', customServer: 'start.sh' })).toThrow(/custom JAR/i);
		expect(() => CustomDriver.parseCreateInput({ displayName: 'Imported', slug: 'imported', customServer: 'mods/server.jar' })).toThrow(/root-level/i);
	});
});
