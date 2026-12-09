import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdirSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { applyTestMigrations } from '../../helpers/migrate';
import { createOwner } from '../../../src/lib/server/adapters/persistence/owner-store';
import {
	createImportSession, getImportSession, listImportSessions, deleteImportSession, updateImportOffset, finalizeImportSession,
	setImportInventory, updateImportSessionReview, attachImportSession, cancelImportSession,
	reserveImport, releaseImportReservation, getActiveImportReservation,
	classifyImportSessionsOnStartup, cleanupExpiredImportSessions, setImportDetection, selectImportRoot, setImportFailure, expireImportSession
} from '../../../src/lib/server/adapters/persistence/import-store';
import { createOperation } from '../../../src/lib/server/adapters/persistence/operation-store';
import { cancelOwnedImportSession } from '../../../src/lib/server/use-cases/imports/sessions';

let db: Database;
const input = {
	id: 'imp-1', ownerId: 1, actorId: 'actor-1', sourceMode: 'same_host' as const,
	stagingPath: '/tmp/worldweaver/imports/imp-1/archive.tar.zst', expectedSize: 5,
	expectedDigest: 'sha256:test', expiresAt: '2099-01-01T00:00:00.000Z'
};

beforeEach(() => { db = new Database(':memory:'); applyTestMigrations(db); createOwner(db, 'admin', 'hash'); });
afterEach(() => db.close());

describe('import store', () => {
	it('persists owner, nullable target, inventory and reviewed values', () => {
		createImportSession(db, input);
		let session = getImportSession(db, 'imp-1', 1);
		expect(session?.targetShardId).toBeNull();
		expect(session?.actorId).toBe('actor-1');
		session = updateImportOffset(db, 'imp-1', 0, 5);
		expect(session.receivedOffset).toBe(5);
		finalizeImportSession(db, 'imp-1', 'verify-1');
		setImportInventory(db, 'imp-1', { worlds: ['world'] });
		updateImportSessionReview(db, 'imp-1', { slug: 'new-world' }, true, 'stopped');
		session = getImportSession(db, 'imp-1')!;
		expect(session.state).toBe('creating_target');
		expect(session.autoApplyAfterCreate).toBe(true);
		expect(session.reviewedTargetValues?.slug).toBe('new-world');
	});

	it('rejects stale or oversized offsets and atomically hands off exactly once', () => {
		createImportSession(db, input);
		expect(() => updateImportOffset(db, 'imp-1', 0, 6)).toThrow();
		updateImportOffset(db, 'imp-1', 0, 5);
		expect(() => updateImportOffset(db, 'imp-1', 0, 5)).toThrow();
		finalizeImportSession(db, 'imp-1', 'verify-1');
		setImportInventory(db, 'imp-1', {});
		updateImportSessionReview(db, 'imp-1', {}, true, 'start');
		db.run("UPDATE import_sessions SET state = 'ready_to_attach' WHERE id = 'imp-1'");
		const first = attachImportSession(db, 'imp-1', 1, 'shard-1', 'apply-1');
		const second = attachImportSession(db, 'imp-1', 1, 'shard-1', 'apply-1');
		expect(first.applyOperationId).toBe('apply-1');
		expect(second.state).toBe('applying');
		expect((db.query("SELECT COUNT(*) AS count FROM operations WHERE kind = 'IMPORT_APPLY'").get() as any).count).toBe(1);
	});

	it('lists owned sessions and removes only finished sessions', () => {
		createImportSession(db, input);
		createImportSession(db, { ...input, id: 'imp-2' });
		expect(listImportSessions(db, 1)).toHaveLength(2);
		expect(() => deleteImportSession(db, 'imp-1', 1)).toThrow();
		db.run("UPDATE import_sessions SET state = 'cancelled' WHERE id = 'imp-1'");
		deleteImportSession(db, 'imp-1', 1);
		expect(getImportSession(db, 'imp-1')).toBeNull();
	});

	it('enforces one active reservation and releases it idempotently', () => {
		createImportSession(db, input);
		reserveImport(db, 'res-1', 'imp-1', 100);
		expect(getActiveImportReservation(db)?.session_id).toBe('imp-1');
		createImportSession(db, { ...input, id: 'imp-2' });
		expect(() => reserveImport(db, 'res-2', 'imp-2', 100)).toThrow();
		releaseImportReservation(db, 'res-1');
		releaseImportReservation(db, 'res-1');
		expect(getActiveImportReservation(db)).toBeNull();
	});

	it('persists detection and fences root selection to one verification generation', () => {
		createImportSession(db, { ...input, expectedDigest: 'a'.repeat(64) });
		updateImportOffset(db, 'imp-1', 0, 5);
		const finalized = finalizeImportSession(db, 'imp-1', 'verify-1');
		const detected = setImportDetection(db, 'imp-1', { status: 'selection_required', candidates: [{ rootPath: 'server', layout: { kind: 'worlds', rootPath: 'server', worldsPath: 'server/worlds' } }] }, null, { revision: finalized.revision, digest: finalized.expectedDigest, verifyOperationId: 'verify-1' });
		expect(detected.state).toBe('root_selection_required');
		const candidateId = (detected.rootDetection?.candidates as Array<{ id: string }>)[0].id;
		const selected = selectImportRoot(db, 'imp-1', candidateId, detected.revision, 'a'.repeat(64), 'verify-2');
		expect(selected.state).toBe('verifying');
		expect(selectImportRoot(db, 'imp-1', candidateId, selected.revision, 'a'.repeat(64), 'verify-3').verifyOperationId).toBe('verify-2');
		expect(() => selectImportRoot(db, 'imp-1', 'other', detected.revision, 'a'.repeat(64), 'verify-4')).toThrow();
		expect((db.query("SELECT COUNT(*) AS count FROM operations WHERE kind = 'IMPORT_VERIFY'").get() as any).count).toBe(2);
	});

	it('ignores stale worker completion and fences expiry/cancel mutations', () => {
		const digest = 'c'.repeat(64);
		createImportSession(db, { ...input, expectedDigest: digest });
		updateImportOffset(db, 'imp-1', 0, 5);
		const finalized = finalizeImportSession(db, 'imp-1', 'verify-1');
		const detected = setImportDetection(db, 'imp-1', { status: 'ready', candidates: [] }, { kind: 'data', rootPath: 'data' }, { revision: finalized.revision, digest, verifyOperationId: 'verify-1' });
		const stale = { revision: finalized.revision, digest, verifyOperationId: 'verify-1' };
		expect(setImportInventory(db, 'imp-1', { stale: true }, stale).state).toBe('verifying');
		expect(getImportSession(db, 'imp-1')?.detectedInventory).toBeNull();
		expect(setImportFailure(db, 'imp-1', { code: 'stale' }, stale).state).toBe('verifying');
		expect(getImportSession(db, 'imp-1')?.verificationError).toBeNull();
		expect(expireImportSession(db, 'imp-1', finalized.revision, 'verify-1')).toBeNull();
		expect(() => cancelImportSession(db, 'imp-1', finalized.revision, 'verify-1')).toThrow();
		expect(detected.detectedInventory).toBeNull();
	});

	it('rejects selection after the session expiry deadline', () => {
		createImportSession(db, { ...input, expectedDigest: 'd'.repeat(64) });
		updateImportOffset(db, 'imp-1', 0, 5);
		const finalized = finalizeImportSession(db, 'imp-1', 'verify-1');
		const detected = setImportDetection(db, 'imp-1', { status: 'selection_required', candidates: [{ layout: { kind: 'worlds', rootPath: 'server', worldsPath: 'server/worlds', mode: 'direct', source: 'container' } }] }, null, { revision: finalized.revision, digest: 'd'.repeat(64), verifyOperationId: 'verify-1' });
		const candidateId = (detected.rootDetection?.candidates as Array<{ id: string }>)[0].id;
		db.run("UPDATE import_sessions SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = 'imp-1'");
		expect(() => selectImportRoot(db, 'imp-1', candidateId, detected.revision, 'd'.repeat(64), 'verify-2')).toThrow('expired');
	});

	it('requeues a stale running verification once and preserves selection state', () => {
		createImportSession(db, { ...input, expectedDigest: 'b'.repeat(64) });
		updateImportOffset(db, 'imp-1', 0, 5);
		const finalized = finalizeImportSession(db, 'imp-1', 'verify-1');
		const detected = setImportDetection(db, 'imp-1', { status: 'selection_required', candidates: [{ layout: { kind: 'worlds', rootPath: 'server', worldsPath: 'server/worlds', mode: 'direct', source: 'container' } }] }, null, { revision: finalized.revision, digest: 'b'.repeat(64), verifyOperationId: 'verify-1' });
		const candidateId = (detected.rootDetection?.candidates as Array<{ id: string }>)[0].id;
		selectImportRoot(db, 'imp-1', candidateId, detected.revision, 'b'.repeat(64), 'verify-2');
		db.run("UPDATE operations SET status = 'running' WHERE id = 'verify-2'");
		classifyImportSessionsOnStartup(db);
		const recovered = getImportSession(db, 'imp-1')!;
		expect(recovered.state).toBe('verifying');
		expect(recovered.verifyOperationId).not.toBe('verify-2');
		expect(recovered.rootDetection?.candidates).toBeTruthy();
		expect(recovered.selectedLayout?.candidateId).toBe(candidateId);
		expect((db.query("SELECT COUNT(*) AS count FROM operations WHERE kind = 'IMPORT_VERIFY'").get() as any).count).toBe(3);
		classifyImportSessionsOnStartup(db);
		expect((db.query("SELECT COUNT(*) AS count FROM operations WHERE kind = 'IMPORT_VERIFY'").get() as any).count).toBe(3);
	});

	it('expires post-verification states and protects manual recovery', () => {
		createImportSession(db, { ...input, expiresAt: '2000-01-01T00:00:00.000Z' });
		db.run("UPDATE import_sessions SET state = 'ready_to_attach' WHERE id = 'imp-1'");
		classifyImportSessionsOnStartup(db);
		expect(getImportSession(db, 'imp-1')?.state).toBe('expired');
		createImportSession(db, { ...input, id: 'imp-2', expiresAt: '2000-01-01T00:00:00.000Z' });
		db.run("UPDATE import_sessions SET state = 'preflight_failed' WHERE id = 'imp-2'");
		createImportSession(db, { ...input, id: 'imp-3' });
		db.run("UPDATE import_sessions SET state = 'manual_recovery_required' WHERE id = 'imp-3'");
		classifyImportSessionsOnStartup(db);
		expect(getImportSession(db, 'imp-2')?.state).toBe('expired');
		expect(() => cancelImportSession(db, 'imp-3')).toThrow();
	});

	it('supports idempotent cancellation before apply and rejects it after apply begins', () => {
		createImportSession(db, input);
		const cancelled = cancelImportSession(db, 'imp-1');
		expect(cancelled.state).toBe('cancelled');
		expect(cancelImportSession(db, 'imp-1').state).toBe('cancelled');
		createImportSession(db, { ...input, id: 'imp-2' });
		db.run("UPDATE import_sessions SET state = 'applying' WHERE id = 'imp-2'");
		expect(() => cancelImportSession(db, 'imp-2')).toThrow();
	});

	it('returns creating_target with a dead CREATE_SHARD to review on restart, and cancel releases its reservation', () => {
		createImportSession(db, { ...input, reservationId: 'res-1' });
		reserveImport(db, 'res-1', 'imp-1', 100);
		createOperation(db, 'create-1', 'CREATE_SHARD', 'shard-1', 'minecraft', 'new-world');
		db.run("UPDATE operations SET status = 'running' WHERE id = 'create-1'");
		db.run("UPDATE import_sessions SET state = 'creating_target', create_operation_id = 'create-1' WHERE id = 'imp-1'");
		classifyImportSessionsOnStartup(db);
		expect(getImportSession(db, 'imp-1')?.state).toBe('target_create_failed');
		expect(cancelOwnedImportSession({ db, id: 'imp-1', ownerId: 1 }).state).toBe('cancelled');
		expect(getActiveImportReservation(db)).toBeNull();
	});

	it('keeps a queued CREATE_SHARD and only cancels creating_target with no live create', () => {
		createImportSession(db, input);
		createOperation(db, 'create-1', 'CREATE_SHARD', 'shard-1', 'minecraft', 'new-world');
		db.run("UPDATE import_sessions SET state = 'creating_target', create_operation_id = 'create-1' WHERE id = 'imp-1'");
		classifyImportSessionsOnStartup(db);
		expect(getImportSession(db, 'imp-1')?.state).toBe('creating_target');
		expect(() => cancelImportSession(db, 'imp-1')).toThrow('being created');

		createImportSession(db, { ...input, id: 'imp-2', reservationId: 'res-2' });
		reserveImport(db, 'res-2', 'imp-2', 100);
		db.run("UPDATE import_sessions SET state = 'creating_target' WHERE id = 'imp-2'");
		expect(cancelOwnedImportSession({ db, id: 'imp-2', ownerId: 1 }).state).toBe('cancelled');
		expect(getActiveImportReservation(db)).toBeNull();

		createImportSession(db, { ...input, id: 'imp-3', expiresAt: '2000-01-01T00:00:00.000Z' });
		db.run("UPDATE import_sessions SET state = 'creating_target' WHERE id = 'imp-3'");
		classifyImportSessionsOnStartup(db);
		expect(getImportSession(db, 'imp-3')?.state).toBe('expired');
	});

	it('classifies active transfer/apply work on restart without deleting sessions', () => {
		createImportSession(db, input);
		db.run("UPDATE import_sessions SET state = 'transferring' WHERE id = 'imp-1'");
		classifyImportSessionsOnStartup(db);
		expect(getImportSession(db, 'imp-1')?.state).toBe('transfer_interrupted');
	});

	it('cleans only expired private staging and releases its reservation', () => {
		const root = `/tmp/worldweaver-import-cleanup-${process.pid}`;
		const staging = `${root}/tmp/imports/imp-1/archive.tar.zst`;
		mkdirSync(`${root}/tmp/imports/imp-1`, { recursive: true });
		writeFileSync(staging, 'partial');
		createImportSession(db, { ...input, stagingPath: staging, reservationId: 'res-1', expiresAt: '2020-01-01T00:00:00.000Z' });
		reserveImport(db, 'res-1', 'imp-1', 100);
		db.run("UPDATE import_sessions SET state = 'expired' WHERE id = 'imp-1'");
		expect(cleanupExpiredImportSessions(db, root)).toBe(1);
		expect(existsSync(`${root}/tmp/imports/imp-1`)).toBe(false);
		expect(getImportSession(db, 'imp-1')).toBeNull();
		expect(getActiveImportReservation(db)).toBeNull();
		rmSync(root, { recursive: true, force: true });
	});
});
