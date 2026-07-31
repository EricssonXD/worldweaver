import type { ContainerObservation } from './runtime-state';
import type { ShardManifestV1 } from './shard';

/** Docker labels Worldweaver stamps on managed containers (see compose/render.ts). */
export const MANAGED_LABELS = {
	managed: 'worldweaver.managed',
	shardId: 'worldweaver.shard-id',
	shardType: 'worldweaver.shard-type',
	shardSlug: 'worldweaver.shard-slug'
} as const;

export type InconsistencyReason =
	| { kind: 'label-mismatch'; containerName: string; label: string; expected: string; actual: string }
	| { kind: 'duplicate-container'; containerName: string };

export interface InconsistentShard {
	shardId: string;
	reasons: InconsistencyReason[];
}

export interface ShardReconciliation {
	/** Shard ids whose container labels match their manifest, or that have no container. */
	consistent: string[];
	inconsistent: InconsistentShard[];
	/** Managed containers whose shard-id label matches no manifest. */
	orphaned: Array<{ containerName: string; shardId: string | null }>;
}

/**
 * Correlate manifests with labeled containers by `worldweaver.shard-id`.
 *
 * Pure classification — never deletes or recreates anything. A manifest with
 * no container is normal (stopped shard). A container with no manifest is
 * orphaned. Duplicate shard-id or label/manifest disagreement marks the shard
 * inconsistent so mutations can be blocked.
 */
export function correlate(
	manifests: ShardManifestV1[],
	containers: ContainerObservation[]
): ShardReconciliation {
	const byId = new Map(manifests.map((m) => [m.id, m]));
	const groups = new Map<string, ContainerObservation[]>();

	for (const container of containers) {
		const id = container.labels[MANAGED_LABELS.shardId] ?? '';
		groups.set(id, [...(groups.get(id) ?? []), container]);
	}

	const inconsistent = new Map<string, InconsistencyReason[]>();
	const orphaned: ShardReconciliation['orphaned'] = [];

	for (const [id, group] of groups) {
		const manifest = id ? byId.get(id) : undefined;

		if (group.length > 1) {
			for (const container of group) {
				if (manifest) {
					inconsistent.set(id, [
						...(inconsistent.get(id) ?? []),
						{ kind: 'duplicate-container', containerName: container.containerName }
					]);
				} else {
					orphaned.push({ containerName: container.containerName, shardId: id || null });
				}
			}
			continue;
		}

		const [container] = group;
		if (!manifest) {
			orphaned.push({ containerName: container.containerName, shardId: id || null });
			continue;
		}

		const expected: Array<[string, string]> = [
			[MANAGED_LABELS.shardType, manifest.driver],
			[MANAGED_LABELS.shardSlug, manifest.slug]
		];
		for (const [label, expectedValue] of expected) {
			const actual = container.labels[label];
			if (actual !== expectedValue) {
				inconsistent.set(id, [
					...(inconsistent.get(id) ?? []),
					{ kind: 'label-mismatch', containerName: container.containerName, label, expected: expectedValue, actual: actual ?? '' }
				]);
			}
		}
	}

	return {
		consistent: manifests.map((m) => m.id).filter((id) => !inconsistent.has(id)),
		inconsistent: [...inconsistent.entries()].map(([shardId, reasons]) => ({ shardId, reasons })),
		orphaned
	};
}
