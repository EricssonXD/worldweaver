import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyTestMigrations } from '../../helpers/migrate';
import { createOwner } from '../../../src/lib/server/adapters/persistence/owner-store';
import {
	cancelOwnedImportSession,
	createSameHostImportSession,
	getImportSessionForOwner,
	listImportSources,
	selectImportRoot,
	serializeImportSession
} from '../../../src/lib/server/use-cases/imports/sessions';
import { createImportSession, finalizeImportSession, setImportDetection, updateImportOffset } from '../../../src/lib/server/adapters/persistence/import-store';

const root = `/tmp/worldweaver-import-sessions-${process.pid}`;
let db: Database;

beforeEach(() => {
	rmSync(root, { recursive: true, force: true });
	mkdirSync(join(root, 'imports'), { recursive: true });
	db = new Database(':memory:');
	applyTestMigrations(db);
	createOwner(db, 'admin', 'hash');
});

function selectionSession() {
	const digest = 'a'.repeat(64);
	createImportSession(db, { id: 'select-1', ownerId: 1, sourceMode: 'browser_upload', stagingPath: '/tmp/private/archive.tar.zst', expectedSize: 1, expectedDigest: digest, expiresAt: '2099-01-01T00:00:00.000Z' });
	updateImportOffset(db, 'select-1', 0, 1);
	const finalized = finalizeImportSession(db, 'select-1', 'verify-select');
	return setImportDetection(db, 'select-1', {
		status: 'selection_required', method: 'manual', digest,
		candidates: [{ rootPath: 'server', worldsPath: 'server/worlds', layout: { kind: 'worlds', rootPath: 'server', worldsPath: 'server/worlds', mode: 'direct', source: 'container' }, evidence: ['manual'], worldRoots: ['world'] }]
	}, null, { revision: finalized.revision, digest, verifyOperationId: 'verify-select' });
}
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

describe('same-host import sessions', () => {
	it('lists only supported regular archive files and rejects arbitrary paths', async () => {
		writeFileSync(join(root, 'imports', 'world.tar.zst'), 'archive');
		writeFileSync(join(root, 'imports', 'world.tar'), 'archive');
		writeFileSync(join(root, 'imports', 'world.zip'), 'archive');
		writeFileSync(join(root, 'imports', 'notes.txt'), 'ignore');
		expect(listImportSources(root).map((source) => source.name)).toEqual(['world.tar', 'world.tar.zst', 'world.zip']);
		await expect(createSameHostImportSession({ db, root, ownerId: 1, sourceName: '../world.tar.zst', sourceStopped: true })).rejects.toMatchObject({ code: 'IMPORT_ARCHIVE_PATH_FORBIDDEN' });
	});

	it('stages an acknowledged source, records its digest, and isolates owners on read/cancel', async () => {
		const body = Buffer.from('archive bytes');
		writeFileSync(join(root, 'imports', 'world.tar.zst'), body);
		const session = await createSameHostImportSession({ db, root, ownerId: 1, sourceName: 'world.tar.zst', sourceStopped: true });
		expect(session.state).toBe('verifying');
		expect(session.expectedSize).toBe(body.length);
		expect(session.expectedDigest).toBe(createHash('sha256').update(body).digest('hex'));
		expect(() => getImportSessionForOwner({ db, id: session.id, ownerId: 2 })).toThrow(/not found/i);
		const cancelled = cancelOwnedImportSession({ db, root, id: session.id, ownerId: 1 });
		expect(cancelled.state).toBe('cancelled');
	});

	it('authenticates root selection, rejects capabilities/stale or malformed input, and serializes no host paths', () => {
		const detected = selectionSession();
		const candidateId = (detected.rootDetection?.candidates as Array<{ id: string }>)[0].id;
		const expectCode = (action: () => unknown, code: string) => {
			let thrown: unknown;
			try { action(); } catch (error) { thrown = error; }
			expect(thrown).toMatchObject({ code });
		};
		expect(() => selectImportRoot({ db, id: 'select-1', ownerId: 2, candidateId, expectedRevision: detected.revision, stagedDigest: 'a'.repeat(64) })).toThrow(/not found/i);
		expectCode(() => selectImportRoot({ db, id: 'select-1', ownerId: 1, candidateId, expectedRevision: detected.revision, stagedDigest: 'A'.repeat(64) }), 'VALIDATION_FAILED');
		expectCode(() => selectImportRoot({ db, id: 'select-1', ownerId: 1, candidateId: '../server', expectedRevision: detected.revision, stagedDigest: 'a'.repeat(64) }), 'VALIDATION_FAILED');
		expectCode(() => selectImportRoot({ db, id: 'select-1', ownerId: 1, candidateId, expectedRevision: detected.revision, stagedDigest: 'a'.repeat(64), capabilitySessionId: 'select-1' }), 'IMPORT_CAPABILITY_INVALID');
		expectCode(() => selectImportRoot({ db, id: 'select-1', ownerId: 1, candidateId, expectedRevision: detected.revision - 1, stagedDigest: 'a'.repeat(64) }), 'IMPORT_STATE_INVALID');
		const ownerDto = serializeImportSession(detected, 'owner');
		const capabilityDto = serializeImportSession(detected, 'capability');
		expect(ownerDto.rootDetection).toBeDefined();
		const inventoryDto = serializeImportSession({ ...detected, detectedInventory: { suggestions: { displayName: { value: 'World', verified: false, source: 'source-metadata' }, secret: { value: 'hidden', verified: false, source: 'source-metadata' } } } }, 'owner');
		expect(inventoryDto.detectedInventory?.suggestions).toMatchObject({ displayName: { value: 'World', verified: false, source: 'source-metadata' } });
		expect(inventoryDto.detectedInventory?.suggestions).not.toHaveProperty('secret');
		expect(ownerDto).not.toHaveProperty('stagingPath');
		expect(ownerDto).not.toHaveProperty('recoveryMetadata');
		expect(capabilityDto).not.toHaveProperty('rootDetection');
		expect(capabilityDto).not.toHaveProperty('selectedLayout');
	});
});
