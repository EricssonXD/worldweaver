import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, rmSync } from 'node:fs';
import { applyTestMigrations } from '../../helpers/migrate';
import { createOwner } from '../../../src/lib/server/adapters/persistence/owner-store';
import { closeDatabase } from '../../../src/lib/server/adapters/persistence/database';
import { createImportSession, finalizeImportSession, setImportDetection, updateImportOffset } from '../../../src/lib/server/adapters/persistence/import-store';
import { POST } from '../../../src/routes/imports/[id]/+server';

const root = `/tmp/worldweaver-import-root-route-${process.pid}`;
let db: Database;

beforeEach(() => {
	closeDatabase();
	rmSync(root, { recursive: true, force: true });
	mkdirSync(root, { recursive: true });
	process.env.WORLDWEAVER_ROOT = root;
	db = new Database(`${root}/worldweaver.db`);
	applyTestMigrations(db);
	createOwner(db, 'admin', 'hash');
	const digest = 'a'.repeat(64);
	createImportSession(db, { id: 'route-select-1', ownerId: 1, sourceMode: 'browser_upload', stagingPath: `${root}/tmp/imports/route-select-1/archive.tar.zst`, expectedSize: 1, expectedDigest: digest, expiresAt: '2099-01-01T00:00:00.000Z' });
	updateImportOffset(db, 'route-select-1', 0, 1);
	const finalized = finalizeImportSession(db, 'route-select-1', 'verify-route');
	setImportDetection(db, 'route-select-1', { status: 'selection_required', method: 'manual', digest, candidates: [{ rootPath: 'server', worldsPath: 'server/worlds', layout: { kind: 'worlds', rootPath: 'server', worldsPath: 'server/worlds', mode: 'direct', source: 'container' }, evidence: ['manual'], worldRoots: ['world'] }] }, null, { revision: finalized.revision, digest, verifyOperationId: 'verify-route' });
	db.close();
});

afterEach(() => {
	closeDatabase();
	rmSync(root, { recursive: true, force: true });
	delete process.env.WORLDWEAVER_ROOT;
});

const request = (body: Record<string, unknown>) => new Request('http://localhost/imports/route-select-1', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('import root selection route', () => {
	it('requires the owner, rejects capability callers, and returns an allowlisted owner DTO', async () => {
		const unauthorized = await POST({ params: { id: 'route-select-1' }, request: request({ action: 'select_root' }), locals: {} } as never);
		expect(unauthorized.status).toBe(401);
		const capability = await POST({ params: { id: 'route-select-1' }, request: request({ action: 'select_root', candidateId: 'x', expectedRevision: 1, stagedDigest: 'a'.repeat(64) }), locals: { ownerId: 1, importCapabilitySessionId: 'route-select-1' } } as never);
		expect(capability.status).toBe(403);

		const db = new Database(`${root}/worldweaver.db`);
		const row = db.query('SELECT revision, root_detection_json FROM import_sessions WHERE id = ?').get('route-select-1') as { revision: number; root_detection_json: string };
		const candidateId = (JSON.parse(row.root_detection_json).candidates as Array<{ id: string }>)[0].id;
		db.close();
		const response = await POST({ params: { id: 'route-select-1' }, request: request({ action: 'select_root', candidateId, expectedRevision: row.revision, stagedDigest: 'a'.repeat(64) }), locals: { ownerId: 1 } } as never);
		expect(response.status).toBe(202);
		const body = await response.json() as { session: Record<string, unknown> };
		expect(body.session.state).toBe('verifying');
		expect(body.session).not.toHaveProperty('stagingPath');
		expect(body.session).not.toHaveProperty('recoveryMetadata');
	});

	it('maps malformed and stale selections to safe client statuses', async () => {
		const invalid = await POST({ params: { id: 'route-select-1' }, request: request({ action: 'select_root', candidateId: '../host', expectedRevision: 1, stagedDigest: 'A'.repeat(64) }), locals: { ownerId: 1 } } as never);
		expect(invalid.status).toBe(400);
		const stale = await POST({ params: { id: 'route-select-1' }, request: request({ action: 'select_root', candidateId: 'missing', expectedRevision: 0, stagedDigest: 'a'.repeat(64) }), locals: { ownerId: 1 } } as never);
		expect(stale.status).toBe(409);
	});
});
