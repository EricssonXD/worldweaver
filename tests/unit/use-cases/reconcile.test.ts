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
	it('automatically removes orphan containers and UUID tmp workspaces', async () => {
		const fake = runtime();
		const tmp = '76e9ecb0-eea7-48c2-947b-ee6b785c9e6a';
		mkdirSync(join(root, 'tmp', tmp), { recursive: true });
		await autoCleanupReconciliation(root, db, fake);
		expect(fake.removed).toBe('ww-orphan');
		expect(existsSync(join(root, 'tmp', tmp))).toBe(false);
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
});
