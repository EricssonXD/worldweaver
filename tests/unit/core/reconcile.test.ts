import { describe, it, expect } from 'bun:test';
import { correlate, MANAGED_LABELS } from '../../../src/lib/server/core/reconcile';
import type { ContainerObservation } from '../../../src/lib/server/core/runtime-state';
import type { ShardManifestV1 } from '../../../src/lib/server/core/shard';

function manifest(id: string, slug = id, driver = 'minecraft.paper'): ShardManifestV1 {
	return {
		schemaVersion: 1,
		id,
		slug,
		displayName: slug,
		driver,
		createdAt: '2026-01-01T00:00:00.000Z',
		runtime: {
			projectName: `ww-${id}`,
			containerName: `ww-${id}-1`,
			image: 'itzg/minecraft-server:latest',
			resources: { memoryMb: 2048, cpuLimit: 2, pidsLimit: 256 },
			ports: [{ name: 'game', hostPort: 25565, containerPort: 25565, protocol: 'tcp' }]
		},
		game: {}
	};
}

function container(
	containerName: string,
	labels: Record<string, string>,
	state: ContainerObservation['state'] = 'running'
): ContainerObservation {
	return { containerName, state, status: state, labels };
}

function labeled(shardId: string, slug: string, driver: string, name = `ww-${shardId}-1`): ContainerObservation {
	return container(name, {
		[MANAGED_LABELS.managed]: 'true',
		[MANAGED_LABELS.shardId]: shardId,
		[MANAGED_LABELS.shardSlug]: slug,
		[MANAGED_LABELS.shardType]: driver
	});
}

describe('correlate — classification matrix', () => {
	it('manifest + matching container → consistent', () => {
		const result = correlate([manifest('a')], [labeled('a', 'a', 'minecraft.paper')]);
		expect(result.consistent).toEqual(['a']);
		expect(result.inconsistent).toEqual([]);
		expect(result.orphaned).toEqual([]);
	});

	it('manifest + no container → consistent (stopped shard)', () => {
		const result = correlate([manifest('a')], []);
		expect(result.consistent).toEqual(['a']);
	});

	it('labeled container + no manifest → orphaned', () => {
		const result = correlate([], [labeled('ghost', 'ghost', 'minecraft.paper')]);
		expect(result.orphaned).toEqual([
			{ containerName: 'ww-ghost-1', shardId: 'ghost' }
		]);
	});

	it('duplicate container for an existing shard → inconsistent', () => {
		const result = correlate(
			[manifest('a')],
			[labeled('a', 'a', 'minecraft.paper', 'ww-a-1'), labeled('a', 'a', 'minecraft.paper', 'ww-a-2')]
		);
		expect(result.consistent).toEqual([]);
		expect(result.inconsistent).toEqual([
			{
				shardId: 'a',
				reasons: [
					{ kind: 'duplicate-container', containerName: 'ww-a-1' },
					{ kind: 'duplicate-container', containerName: 'ww-a-2' }
				]
			}
		]);
	});

	it('duplicate containers with no manifest → both orphaned', () => {
		const result = correlate([], [labeled('ghost', 'g', 'minecraft.paper', 'c1'), labeled('ghost', 'g', 'minecraft.paper', 'c2')]);
		expect(result.orphaned).toEqual([
			{ containerName: 'c1', shardId: 'ghost' },
			{ containerName: 'c2', shardId: 'ghost' }
		]);
	});

	it('slug label mismatch → inconsistent label-mismatch', () => {
		const result = correlate([manifest('a', 'real')], [labeled('a', 'imposter', 'minecraft.paper')]);
		expect(result.inconsistent).toEqual([
			{
				shardId: 'a',
				reasons: [
					{
						kind: 'label-mismatch',
						containerName: 'ww-a-1',
						label: MANAGED_LABELS.shardSlug,
						expected: 'real',
						actual: 'imposter'
					}
				]
			}
		]);
	});

	it('driver label mismatch → inconsistent label-mismatch', () => {
		const result = correlate([manifest('a')], [labeled('a', 'a', 'minecraft.vanilla')]);
		expect(result.inconsistent[0].reasons).toEqual([
			{
				kind: 'label-mismatch',
				containerName: 'ww-a-1',
				label: MANAGED_LABELS.shardType,
				expected: 'minecraft.paper',
				actual: 'minecraft.vanilla'
			}
		]);
	});

	it('managed container without shard-id label → orphaned (null id)', () => {
		const result = correlate([], [container('ww-odd', { [MANAGED_LABELS.managed]: 'true' })]);
		expect(result.orphaned).toEqual([{ containerName: 'ww-odd', shardId: null }]);
	});

	it('mixed set classifies each independently', () => {
		const result = correlate(
			[manifest('ok'), manifest('bad')],
			[
				labeled('ok', 'ok', 'minecraft.paper'),
				labeled('bad', 'wrong-slug', 'minecraft.paper'),
				labeled('ghost', 'ghost', 'minecraft.paper')
			]
		);
		expect(result.consistent).toEqual(['ok']);
		expect(result.inconsistent.map((i) => i.shardId)).toEqual(['bad']);
		expect(result.orphaned).toEqual([{ containerName: 'ww-ghost-1', shardId: 'ghost' }]);
	});
});
