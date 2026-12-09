import { describe, it, expect, afterEach } from 'bun:test';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import type { ContainerRuntime } from '../../../src/lib/server/contracts/container-runtime';
import { MANAGED_LABELS } from '../../../src/lib/server/core/reconcile';
import { autoCleanupReconciliation, removeAbandonedTmpDir, removeOrphanedContainer } from '../../../src/lib/server/use-cases/shards/reconcile';

const root = join('/tmp', `worldweaver-reconcile-${process.pid}-${Date.now()}`);
const db = { query: () => ({ get: () => null }) } as unknown as Database;

function runtime(containerName = 'ww-orphan') {
	let removed = '';
	return {
		get removed() { return removed; },
		listManaged: async () => [{
			containerName,
			state: 'exited' as const,
			status: 'Exited',
			labels: { [MANAGED_LABELS.managed]: 'true' }
		}],
		removeContainer: async (name: string) => { removed = name; }
	} as unknown as ContainerRuntime & { readonly removed: string };
}

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('reconciliation repairs', () => {
	it('automatically removes UUID tmp workspaces but leaves unmatched containers', async () => {
		const fake = runtime();
		const tmp = '76e9ecb0-eea7-48c2-947b-ee6b785c9e6a';
		mkdirSync(join(root, 'tmp', tmp), { recursive: true });
		await autoCleanupReconciliation(root, db, fake);
		expect(fake.removed).toBe('');
		expect(existsSync(join(root, 'tmp', tmp))).toBe(false);
	});

	it('never removes containers when two roots share one Docker daemon', async () => {
		const removed: string[] = [];
		const container = (shardId: string) => ({
			containerName: `ww-${shardId}`,
			state: 'running' as const,
			status: 'Up',
			labels: { [MANAGED_LABELS.managed]: 'true', [MANAGED_LABELS.shardId]: shardId }
		});
		const sharedDaemon = {
			listManaged: async () => [container('shard-a'), container('shard-b')],
			removeContainer: async (name: string) => { removed.push(name); }
		} as unknown as ContainerRuntime;
		// Neither root has manifests for the other's shards, so each sees the other's containers as unmatched.
		await autoCleanupReconciliation(join(root, 'root-a'), db, sharedDaemon);
		await autoCleanupReconciliation(join(root, 'root-b'), db, sharedDaemon);
		expect(removed).toEqual([]);
	});

	it('does not clean while an operation is active', async () => {
		const fake = runtime();
		const activeDb = { query: () => ({ get: () => ({ status: 'running' }) }) } as unknown as Database;
		await autoCleanupReconciliation(root, activeDb, fake);
		expect(fake.removed).toBe('');
	});

	it('removes a freshly confirmed orphan container', async () => {
		const fake = runtime();
		await removeOrphanedContainer(root, db, fake, 'ww-orphan');
		expect(fake.removed).toBe('ww-orphan');
	});

	it('rejects a container that is no longer orphaned', async () => {
		const fake = runtime('ww-different');
		await expect(removeOrphanedContainer(root, db, fake, 'ww-orphan')).rejects.toThrow('no longer an orphaned');
		expect(fake.removed).toBe('');
	});

	it('deletes only a UUID-named abandoned tmp directory', () => {
		const name = '76e9ecb0-eea7-48c2-947b-ee6b785c9e6a';
		mkdirSync(join(root, 'tmp', name), { recursive: true });
		removeAbandonedTmpDir(root, db, name);
		expect(existsSync(join(root, 'tmp', name))).toBe(false);
		const activeDb = { query: () => ({ get: () => ({ status: 'running' }) }) } as unknown as Database;
		mkdirSync(join(root, 'tmp', name), { recursive: true });
		expect(() => removeAbandonedTmpDir(root, activeDb, name)).toThrow('operation is running');
		expect(() => removeAbandonedTmpDir(root, db, '../victim')).toThrow('Invalid temporary directory');
	});

	it('refuses to delete a tmp directory owned by an import session or its recovery journal', () => {
		const name = '76e9ecb0-eea7-48c2-947b-ee6b785c9e6a';
		mkdirSync(join(root, 'tmp', name), { recursive: true });
		const importDb = { query: (sql: string) => ({ get: () => (sql.includes('import_recovery') ? { 1: 1 } : null) }) } as unknown as Database;
		expect(() => removeAbandonedTmpDir(root, importDb, name)).toThrow('not abandoned');
		expect(existsSync(join(root, 'tmp', name))).toBe(true);
	});
});
