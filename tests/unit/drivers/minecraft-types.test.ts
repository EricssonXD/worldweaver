import { afterEach, describe, expect, it } from 'bun:test';
import { FabricDriver } from '../../../src/lib/server/drivers/minecraft-fabric';
import { ForgeDriver } from '../../../src/lib/server/drivers/minecraft-forge';
import { NeoForgeDriver } from '../../../src/lib/server/drivers/minecraft-neoforge';
import { QuiltDriver } from '../../../src/lib/server/drivers/minecraft-quilt';

const context = { shardRoot: '/tmp/worldweaver-test-minecraft-types' };
const drivers = [
	{ driver: FabricDriver, id: 'minecraft.fabric', type: 'FABRIC' },
	{ driver: ForgeDriver, id: 'minecraft.forge', type: 'FORGE' },
	{ driver: NeoForgeDriver, id: 'minecraft.neoforge', type: 'NEOFORGE' },
	{ driver: QuiltDriver, id: 'minecraft.quilt', type: 'QUILT' }
] as const;
const originalTransport = process.env.WORLDWEAVER_TERMINAL_TRANSPORT;

afterEach(() => {
	if (originalTransport === undefined) delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
	else process.env.WORLDWEAVER_TERMINAL_TRANSPORT = originalTransport;
});

describe('modded Minecraft server drivers', () => {
	for (const { driver, id, type } of drivers) {
		it(`${id} creates a ${type} deployment`, () => {
			process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'legacy';
			const input = driver.parseCreateInput({
				displayName: 'Modded World',
				slug: id.replaceAll('.', '-'),
				minecraftVersion: '1.21.1'
			});
			const manifest = driver.createManifest(input, context);
			const spec = driver.createDeployment(manifest, { rconPassword: 'secret' });

			expect(driver.id).toBe(id);
			expect(manifest.driver).toBe(id);
			expect(spec.environment.TYPE).toBe(type);
			expect(spec.environment.INIT_MEMORY).toBe('4096M');
			expect(spec.environment.MAX_MEMORY).toBe('8192M');
			expect(spec.environment.VERSION).toBe('1.21.1');
			if (id === 'minecraft.neoforge') {
				const exact = driver.parseCreateInput({ displayName: 'Exact', slug: 'exact-neoforge', minecraftVersion: '1.21.1', loaderVersion: '21.1.216' });
				const exactManifest = driver.createManifest(exact, context);
				expect(driver.createDeployment(exactManifest, { rconPassword: 'secret' }).environment.NEOFORGE_VERSION).toBe('21.1.216');
			}
		});
	}

	it('pins the Fabric and Quilt loader version when one is set', () => {
		for (const [driver, env] of [[FabricDriver, 'FABRIC_LOADER_VERSION'], [QuiltDriver, 'QUILT_LOADER_VERSION']] as const) {
			const exact = driver.createManifest(driver.parseCreateInput({ displayName: 'Exact', slug: 'exact-loader', minecraftVersion: '1.21.1', loaderVersion: '0.16.10' }), context);
			expect(driver.createDeployment(exact, { rconPassword: 'secret' }).environment[env]).toBe('0.16.10');
			const latest = driver.createManifest(driver.parseCreateInput({ displayName: 'Latest', slug: 'latest-loader', minecraftVersion: '1.21.1' }), context);
			expect(driver.createDeployment(latest, { rconPassword: 'secret' }).environment[env]).toBeUndefined();
		}
	});
});
