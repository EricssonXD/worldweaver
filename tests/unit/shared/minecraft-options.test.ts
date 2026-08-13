import { describe, expect, it } from 'bun:test';
import { fetchMinecraftVersions, minecraftVersionLabel } from '../../../src/lib/shared/minecraft-options';

describe('Minecraft chooser options', () => {
	it('keeps the create and import version list deterministic', async () => {
		const result = await fetchMinecraftVersions(async () => new Response(JSON.stringify({ versions: ['1.20.1', '1.21.1', '1.20.1'] }), { status: 200 }), '1.22.0');
		expect(result).toEqual({ versions: ['LATEST', '1.22.0', '1.20.1', '1.21.1'], error: null });
		expect(minecraftVersionLabel('LATEST')).toBe('Latest release');
	});

	it('preserves a current value when the catalog is unavailable', async () => {
		const result = await fetchMinecraftVersions(async () => new Response(JSON.stringify({ message: 'offline' }), { status: 503 }), '1.21.1');
		expect(result).toEqual({ versions: ['1.21.1'], error: 'offline' });
	});
});
