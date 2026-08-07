import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { rmSync, existsSync } from 'node:fs';
import { Database } from 'bun:sqlite';

import { applyTestMigrations } from '../../helpers/migrate';
import { ownerExists, createOwner, getOwner, getOwnerByUsername } from '../../../src/lib/server/adapters/persistence/owner-store';
import { createSession, getSession, deleteSession, touchSession, deleteExpiredSessions } from '../../../src/lib/server/adapters/persistence/session-store';
import { createOperation, claimOperation, completeOperation, interruptRunningOperations, getOperation, hasRunningOperation } from '../../../src/lib/server/adapters/persistence/operation-store';
import { writeAuditEvent, getRecentAuditEvents } from '../../../src/lib/server/adapters/persistence/audit-store';
import { getSettings, updateSettings } from '../../../src/lib/server/adapters/persistence/settings-store';

const TEST_DB = '/tmp/worldweaver-test-persistence.db';

let db: Database;

beforeEach(() => {
	rmSync(TEST_DB, { force: true });
	db = new Database(TEST_DB);
	db.run('PRAGMA journal_mode = WAL');
	db.run('PRAGMA foreign_keys = ON');
	applyTestMigrations(db);
});

afterEach(() => {
	db.close();
	rmSync(TEST_DB, { force: true });
	if (existsSync(TEST_DB + '-wal')) rmSync(TEST_DB + '-wal', { force: true });
	if (existsSync(TEST_DB + '-shm')) rmSync(TEST_DB + '-shm', { force: true });
});

describe('owner store', () => {
	it('ownerExists returns false when no owner', () => {
		expect(ownerExists(db)).toBe(false);
	});

	it('createOwner creates owner with id=1', () => {
		createOwner(db, 'admin', 'hash123');
		expect(ownerExists(db)).toBe(true);
	});

	it('getOwner returns owner row', () => {
		createOwner(db, 'admin', 'hash123');
		const owner = getOwner(db);
		expect(owner).not.toBeNull();
		expect(owner!.username).toBe('admin');
	});

	it('getOwnerByUsername finds by username', () => {
		createOwner(db, 'admin', 'hash123');
		const owner = getOwnerByUsername(db, 'admin');
		expect(owner).not.toBeNull();
		expect(owner!.password_hash).toBe('hash123');
	});

	it('getOwnerByUsername returns null for unknown', () => {
		expect(getOwnerByUsername(db, 'nobody')).toBeNull();
	});

	it('can only create one owner row (id=1 constraint)', () => {
		createOwner(db, 'admin', 'hash123');
		expect(() => createOwner(db, 'admin2', 'hash456')).toThrow();
	});
});

describe('session store', () => {
	beforeEach(() => {
		createOwner(db, 'admin', 'hash123');
	});

	it('createSession and getSession round-trip', () => {
		createSession(db, 'hash-token', 1, '2099-01-01T00:00:00.000Z');
		const session = getSession(db, 'hash-token');
		expect(session).not.toBeNull();
		expect(session!.owner_id).toBe(1);
	});

	it('getSession returns null for unknown', () => {
		expect(getSession(db, 'nonexistent')).toBeNull();
	});

	it('deleteSession removes the row', () => {
		createSession(db, 'hash-token', 1, '2099-01-01T00:00:00.000Z');
		deleteSession(db, 'hash-token');
		expect(getSession(db, 'hash-token')).toBeNull();
	});

	it('touchSession updates last_seen_at', () => {
		createSession(db, 'hash-token', 1, '2099-01-01T00:00:00.000Z');
		db.run('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?', ['2000-01-01T00:00:00.000Z', 'hash-token']);
		const before = getSession(db, 'hash-token')!;
		touchSession(db, 'hash-token');
		const after = getSession(db, 'hash-token')!;
		expect(after.last_seen_at).not.toBe(before.last_seen_at);
	});

	it('deleteExpiredSessions removes expired rows', () => {
		createSession(db, 'expired', 1, '2020-01-01T00:00:00.000Z');
		createSession(db, 'valid', 1, '2099-01-01T00:00:00.000Z');
		deleteExpiredSessions(db);
		expect(getSession(db, 'expired')).toBeNull();
		expect(getSession(db, 'valid')).not.toBeNull();
	});
});

describe('operation store', () => {
	it('create and get operation round-trip', () => {
		createOperation(db, 'op-1', 'CREATE_SHARD', 'shard-1', 'minecraft', 'my-world');
		const op = getOperation(db, 'op-1');
		expect(op).not.toBeNull();
		expect(op!.kind).toBe('CREATE_SHARD');
		expect(op!.status).toBe('queued');
	});

	it('claimOperation transitions queued→running', () => {
		createOperation(db, 'op-1', 'BACKUP', 'shard-1', null, null);
		const claimed = claimOperation(db, 'op-1');
		expect(claimed).toBe(true);
		const op = getOperation(db, 'op-1');
		expect(op!.status).toBe('running');
	});

	it('claimOperation returns false if already claimed', () => {
		createOperation(db, 'op-1', 'BACKUP', 'shard-1', null, null);
		claimOperation(db, 'op-1');
		const claimedAgain = claimOperation(db, 'op-1');
		expect(claimedAgain).toBe(false);
	});

	it('completeOperation sets succeeded', () => {
		createOperation(db, 'op-1', 'BACKUP', 'shard-1', null, null);
		claimOperation(db, 'op-1');
		completeOperation(db, 'op-1', 'succeeded', 'Done');
		const op = getOperation(db, 'op-1');
		expect(op!.status).toBe('succeeded');
		expect(op!.stage).toBe('completed');
	});

	it('interruptRunningOperations marks running as interrupted', () => {
		createOperation(db, 'op-1', 'BACKUP', 'shard-1', null, null);
		claimOperation(db, 'op-1');
		createOperation(db, 'op-2', 'BACKUP', 'shard-2', null, null);
		interruptRunningOperations(db);
		expect(getOperation(db, 'op-1')!.status).toBe('interrupted');
		expect(getOperation(db, 'op-2')!.status).toBe('queued');
	});

	it('hasRunningOperation detects active ops', () => {
		expect(hasRunningOperation(db)).toBe(false);
		createOperation(db, 'op-1', 'BACKUP', 'shard-1', null, null);
		expect(hasRunningOperation(db)).toBe(true);
	});

	it('hasRunningOperation returns false when all complete', () => {
		createOperation(db, 'op-1', 'BACKUP', 'shard-1', null, null);
		claimOperation(db, 'op-1');
		completeOperation(db, 'op-1', 'succeeded', 'Done');
		expect(hasRunningOperation(db)).toBe(false);
	});
});

describe('audit store', () => {
	it('writeAuditEvent and getRecentAuditEvents round-trip', () => {
		writeAuditEvent(db, 'SHARD_CREATED', 'shard-1', { slug: 'my-world' }, '127.0.0.1');
		const events = getRecentAuditEvents(db);
		expect(events.length).toBe(1);
		expect(events[0].action).toBe('SHARD_CREATED');
	});

	it('stores details as JSON', () => {
		writeAuditEvent(db, 'TEST', null, { key: 'value', nested: { a: 1 } });
		const events = getRecentAuditEvents(db);
		const details = JSON.parse(events[0].details_json);
		expect(details.nested.a).toBe(1);
	});

	it('redacts import paths and capability material', () => {
		writeAuditEvent(db, 'shard.import.failed', '/srv/worldweaver/tmp/archive.tar.zst', {
			operationId: 'op-1', token: 'secret-token', archivePath: '/srv/private', code: 'IMPORT_ARCHIVE_INVALID'
		});
		const event = getRecentAuditEvents(db)[0];
		expect(event.target).toBeNull();
		expect(event.details_json).not.toContain('secret-token');
		expect(event.details_json).not.toContain('/srv/private');
		expect(JSON.parse(event.details_json).operationId).toBe('op-1');
	});
});

describe('settings store', () => {
	it('getSettings returns defaults when no row modified', () => {
		const s = getSettings(db);
		expect(s.tcp_port_start).toBe(25565);
		expect(s.tcp_port_end).toBe(26000);
	});

	it('updateSettings modifies values', () => {
		updateSettings(db, { tcp_port_start: 30000, tcp_port_end: 30100 });
		const s = getSettings(db);
		expect(s.tcp_port_start).toBe(30000);
		expect(s.tcp_port_end).toBe(30100);
		expect(s.udp_port_start).toBe(25565); // unchanged
	});

	it('getSettings returns updated values from DB', () => {
		updateSettings(db, { udp_port_start: 30000 });
		// Re-read from fresh query
		const s = getSettings(db);
		expect(s.udp_port_start).toBe(30000);
	});
});
