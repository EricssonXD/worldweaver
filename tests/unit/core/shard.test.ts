import { describe, it, expect } from 'bun:test';
import { containerName, projectName, shardFamily, manifestFilePath, composeFilePath } from '../../../src/lib/server/core/shard';

describe('shard helpers', () => {
	it('containerName prefixes with ww-', () => {
		expect(containerName('abc-123')).toBe('ww-abc-123');
	});

	it('projectName prefixes with ww-', () => {
		expect(projectName('abc-123')).toBe('ww-abc-123');
	});

	it('shardFamily maps minecraft drivers to minecraft', () => {
		expect(shardFamily('minecraft.paper')).toBe('minecraft');
		expect(shardFamily('minecraft.vanilla')).toBe('minecraft');
		expect(shardFamily('minecraft.fabric')).toBe('minecraft');
		expect(shardFamily('minecraft.forge')).toBe('minecraft');
		expect(shardFamily('minecraft.neoforge')).toBe('minecraft');
		expect(shardFamily('minecraft.quilt')).toBe('minecraft');
		expect(shardFamily('minecraft.modrinth')).toBe('minecraft');
	});

	it('shardFamily maps corekeeper', () => {
		expect(shardFamily('corekeeper')).toBe('corekeeper');
	});

	it('manifestFilePath builds path', () => {
		expect(manifestFilePath('/root/shards/mc/my-world')).toBe('/root/shards/mc/my-world/shard.json');
	});

	it('composeFilePath builds path', () => {
		expect(composeFilePath('/root/shards/mc/my-world')).toBe('/root/shards/mc/my-world/compose.yaml');
	});
});
