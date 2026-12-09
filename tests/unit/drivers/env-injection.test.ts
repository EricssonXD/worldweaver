import { describe, expect, it } from 'bun:test';
import { PaperDriver } from '../../../src/lib/server/drivers/minecraft-paper';
import { ModrinthDriver } from '../../../src/lib/server/drivers/minecraft-modrinth';
import { CustomDriver } from '../../../src/lib/server/drivers/minecraft-custom';
import { CurseForgeDriver, FtbDriver } from '../../../src/lib/server/drivers/minecraft-mod-platform';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

const base = { displayName: 'Pack', slug: 'pack', memoryMb: 4096, cpuLimit: 2, port: 0, onlineMode: true, whitelistEnabled: false };
const evil = ['1.21.1\nJVM_OPTS=-Dx', '1.21.1\rRCON_PASSWORD=x', 'abc\0', 'has space'];

function expectRejected(parse: () => unknown): void {
	try {
		parse();
	} catch (err) {
		expect(err).toBeInstanceOf(WorldweaverError);
		expect((err as WorldweaverError).code).toBe('VALIDATION_FAILED');
		return;
	}
	throw new Error('expected VALIDATION_FAILED');
}

describe('driver inputs that reach the container .env', () => {
	it('rejects line breaks and NUL in every env-bound field', () => {
		for (const value of evil) {
			expectRejected(() => PaperDriver.parseCreateInput({ ...base, minecraftVersion: value }));
			for (const field of ['modpackProjectId', 'modpackVersionId', 'minecraftVersion']) {
				expectRejected(() => ModrinthDriver.parseCreateInput({ ...base, modpackProjectId: 'AANobbMI', modpackVersionId: 'abc123', minecraftVersion: '1.21.1', [field]: value }));
			}
			for (const field of ['curseforgeSlug', 'curseforgeFileId', 'minecraftVersion']) {
				expectRejected(() => CurseForgeDriver.parseCreateInput({ ...base, curseforgeSlug: 'atm8', [field]: value }));
			}
			for (const field of ['ftbModpackId', 'ftbVersionId']) {
				expectRejected(() => FtbDriver.parseCreateInput({ ...base, ftbModpackId: '31', [field]: value }));
			}
		}
		expectRejected(() => CustomDriver.parseCreateInput({ ...base, customServer: 'server.jar\nJVM_OPTS=x.jar' }));
	});

	it('still accepts real versions and catalog IDs', () => {
		expect(PaperDriver.parseCreateInput({ ...base, minecraftVersion: '1.20.5-pre1' }).minecraftVersion).toBe('1.20.5-pre1');
		expect(PaperDriver.parseCreateInput({ ...base, minecraftVersion: 'LATEST' }).minecraftVersion).toBe('LATEST');
		expect(CurseForgeDriver.parseCreateInput({ ...base, curseforgeSlug: 'all-the-mods-9', curseforgeFileId: '' }).curseforgeFileId).toBeUndefined();
		expect(FtbDriver.parseCreateInput({ ...base, ftbModpackId: '31', ftbVersionId: '42' }).ftbVersionId).toBe('42');
	});
});
