import { describe, expect, it } from 'bun:test';
import { validateImportCompatibility } from '../../../src/lib/server/use-cases/imports/compatibility';

function target(driver = 'minecraft.paper', version = '1.21.1'): Record<string, unknown> {
	return { driver, game: { version } };
}

describe('import compatibility', () => {
	it('accepts direct Minecraft targets without catalog IDs', async () => {
		await expect(validateImportCompatibility({ target: target('minecraft.fabric') })).resolves.toMatchObject({
			compatible: true,
			driverId: 'minecraft.fabric',
			minecraftVersion: '1.21.1'
		});
	});

	it('accepts a custom JAR target without a Minecraft version', async () => {
		await expect(validateImportCompatibility({ target: { driver: 'minecraft.custom', game: { customServer: 'server.jar' } } })).resolves.toMatchObject({ compatible: true, driverId: 'minecraft.custom', minecraftVersion: '' });
	});

	it('accepts every registered direct Minecraft driver', async () => {
		for (const driver of ['minecraft.vanilla', 'minecraft.paper', 'minecraft.fabric', 'minecraft.forge', 'minecraft.neoforge', 'minecraft.quilt']) {
			await expect(validateImportCompatibility({ target: target(driver) })).resolves.toMatchObject({ driverId: driver });
		}
	});

	it('rejects catalog-only, unknown, and non-Minecraft drivers', async () => {
		for (const driver of ['minecraft.modrinth', 'minecraft.curseforge', 'minecraft.ftb', 'corekeeper', 'fabric.arbitrary']) {
			await expect(validateImportCompatibility({ target: target(driver) })).rejects.toMatchObject({ code: 'IMPORT_TARGET_UNSUPPORTED' });
		}
	});

	it('requires a custom JAR path for the custom runtime', async () => {
		await expect(validateImportCompatibility({ target: { driver: 'minecraft.custom', game: {} } })).rejects.toMatchObject({ code: 'IMPORT_TARGET_INCOMPATIBLE' });
	});

	it('requires a non-empty Minecraft version', async () => {
		await expect(validateImportCompatibility({ target: target('minecraft.paper', '') })).rejects.toMatchObject({ code: 'IMPORT_TARGET_INCOMPATIBLE' });
		await expect(validateImportCompatibility({ target: { driver: 'minecraft.paper' } })).rejects.toMatchObject({ code: 'IMPORT_TARGET_INCOMPATIBLE' });
	});
});
