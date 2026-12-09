import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { applyTestMigrations } from '../../helpers/migrate';
import { createOwner } from '../../../src/lib/server/adapters/persistence/owner-store';
import { classifyImportSessionsOnStartup } from '../../../src/lib/server/adapters/persistence/import-store';
import { appendImportChunk, capabilityFor, createTransferSession, finalizeTransfer } from '../../../src/lib/server/use-cases/imports/transfer';

const root = `/tmp/worldweaver-import-transfer-${process.pid}`;
let db: Database;
const body = new TextEncoder().encode('archive chunk');
const checksum = createHash('sha256').update(body).digest('hex');
const stream = () => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(body); controller.close(); } });

beforeEach(() => {
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'tmp', 'imports'), { recursive: true });
  db = new Database(':memory:');
  applyTestMigrations(db);
  createOwner(db, 'admin', 'hash');
});
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

describe('import transfer', () => {
  it('appends a checked chunk, makes retries idempotent, and finalizes by streaming digest', async () => {
    const created = createTransferSession({ db, root, ownerId: 1, sourceMode: 'browser_upload', expectedSize: body.length, sourceStopped: true });
    expect(capabilityFor(db, created.capability, 1, created.session.id)?.sessionId).toBe(created.session.id);
    const first = await appendImportChunk({ db, root, id: created.session.id, ownerId: 1, expectedOffset: 0, body: stream(), chunkChecksum: checksum });
    expect(first.receivedOffset).toBe(body.length);
    const retry = await appendImportChunk({ db, root, id: created.session.id, ownerId: 1, expectedOffset: 0, body: stream(), chunkChecksum: checksum });
    expect(retry.receivedOffset).toBe(body.length);
    const finalized = await finalizeTransfer({ db, root, id: created.session.id, ownerId: 1 });
    expect(finalized.state).toBe('verifying');
    expect(finalized.expectedDigest).toBe(createHash('sha256').update(body).digest('hex'));
    expect((db.query("SELECT COUNT(*) AS count FROM operations WHERE kind = 'IMPORT_VERIFY'").get() as { count: number }).count).toBe(1);
  });

  it('finalizes a fully received upload that a restart marked transfer_interrupted, queuing one verification', async () => {
    const created = createTransferSession({ db, root, ownerId: 1, sourceMode: 'browser_upload', expectedSize: body.length, sourceStopped: true });
    await appendImportChunk({ db, root, id: created.session.id, ownerId: 1, expectedOffset: 0, body: stream() });
    classifyImportSessionsOnStartup(db);
    expect((db.query('SELECT state FROM import_sessions WHERE id = ?').get(created.session.id) as { state: string }).state).toBe('transfer_interrupted');
    expect((await finalizeTransfer({ db, root, id: created.session.id, ownerId: 1 })).state).toBe('verifying');
    expect((await finalizeTransfer({ db, root, id: created.session.id, ownerId: 1 })).state).toBe('verifying');
    expect((db.query("SELECT COUNT(*) AS count FROM operations WHERE kind = 'IMPORT_VERIFY'").get() as { count: number }).count).toBe(1);
  });

  it('refuses to finalize an interrupted upload whose staged file does not match', async () => {
    const created = createTransferSession({ db, root, ownerId: 1, sourceMode: 'browser_upload', expectedSize: body.length, sourceStopped: true });
    await appendImportChunk({ db, root, id: created.session.id, ownerId: 1, expectedOffset: 0, body: stream() });
    classifyImportSessionsOnStartup(db);
    appendFileSync(join(root, 'tmp', 'imports', created.session.id, 'archive.tar.zst'), 'x');
    await expect(finalizeTransfer({ db, root, id: created.session.id, ownerId: 1 })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect((db.query("SELECT COUNT(*) AS count FROM operations WHERE kind = 'IMPORT_VERIFY'").get() as { count: number }).count).toBe(0);
  });

  it('rejects stale offsets and bad chunk checksums', async () => {
    const created = createTransferSession({ db, root, ownerId: 1, sourceMode: 'remote_cli', expectedSize: body.length, sourceStopped: true });
    await expect(appendImportChunk({ db, root, id: created.session.id, ownerId: 1, expectedOffset: 0, body: stream(), chunkChecksum: '0'.repeat(64) })).rejects.toMatchObject({ code: 'IMPORT_CHUNK_CHECKSUM_MISMATCH' });
    await expect(appendImportChunk({ db, root, id: created.session.id, ownerId: 1, expectedOffset: 1, body: stream(), chunkChecksum: checksum })).rejects.toMatchObject({ code: 'IMPORT_CHUNK_INVALID' });
  });
});
