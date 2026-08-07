import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Database } from 'bun:sqlite';
import type { ImportSession, ImportSourceMode } from '$lib/server/core/import';
import { WorldweaverError } from '$lib/server/core/errors';
import {
  cancelImportSession,
  createImportSession,
  createImportToken,
  finalizeImportSession,
  getImportChunk,
  getImportSession,
  getImportToken,
  releaseImportReservation,
  reserveImport,
  updateImportOffset,
  updateImportReservationUsage
} from '$lib/server/adapters/persistence/import-store';
import { IMPORT_PREFLIGHT_LIMITS } from '$lib/server/adapters/import/preflight';
import { IMPORT_STAGING_LIMITS } from '$lib/server/adapters/import/staging';
import { hashFile } from '$lib/server/adapters/backup/archive';

export const IMPORT_TRANSFER_LIMITS = {
  maxChunkBytes: 8 * 1024 * 1024,
  expiryMs: 24 * 60 * 60 * 1000
} as const;

const locks = new Map<string, Promise<void>>();

function reservationBytes(size: number): number {
  return size + Math.min(IMPORT_PREFLIGHT_LIMITS.maxExpandedBytes, size * IMPORT_PREFLIGHT_LIMITS.maxCompressionRatio) + IMPORT_STAGING_LIMITS.reservationMarginBytes;
}

function validSize(size: unknown): asserts size is number {
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > IMPORT_STAGING_LIMITS.maxArchiveBytes) {
    throw new WorldweaverError('IMPORT_LIMIT_EXCEEDED', 'Import archive size is outside the supported limit');
  }
}

function safeId(id: string): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
}

function stagingPath(root: string, id: string): string {
  safeId(id);
  return join(resolve(root, 'tmp', 'imports', id), 'archive.tar.zst');
}

async function withSessionLock<T>(id: string, task: () => Promise<T>): Promise<T> {
  const previous = locks.get(id) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const queued = previous.then(() => current);
  locks.set(id, queued);
  await previous;
  try { return await task(); } finally {
    release();
    if (locks.get(id) === queued) locks.delete(id);
  }
}

function tokenHash(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface CreateTransferOptions {
  db: Database;
  root: string;
  ownerId: number;
  actorId?: string | null;
  sourceMode: Extract<ImportSourceMode, 'browser_upload' | 'remote_cli'>;
  expectedSize: number;
  expectedDigest?: string | null;
  sourceStopped: boolean;
}

export interface CreatedTransfer {
  session: ImportSession;
  capability: string;
}

export function createTransferSession(options: CreateTransferOptions): CreatedTransfer {
  validSize(options.expectedSize);
  if (options.sourceStopped !== true) throw new WorldweaverError('VALIDATION_FAILED', 'The source server must be stopped before import');
  if (options.expectedDigest !== undefined && options.expectedDigest !== null && !/^[0-9a-f]{64}$/.test(options.expectedDigest)) {
    throw new WorldweaverError('IMPORT_CHECKSUM_MISMATCH', 'Import archive checksum is invalid');
  }
  const id = crypto.randomUUID();
  const reservationId = crypto.randomUUID();
  const root = resolve(options.root);
  const path = stagingPath(root, id);
  const capability = randomBytes(32).toString('base64url');
  try {
    mkdirSync(join(root, 'tmp', 'imports', id), { recursive: true, mode: 0o700 });
    const session = createImportSession(options.db, {
      id,
      ownerId: options.ownerId,
      actorId: options.actorId,
      sourceMode: options.sourceMode,
      stagingPath: path,
      expectedSize: options.expectedSize,
      expectedDigest: options.expectedDigest ?? null,
      expiresAt: new Date(Date.now() + IMPORT_TRANSFER_LIMITS.expiryMs).toISOString(),
      reservationId
    });
    options.db.run('UPDATE import_sessions SET recovery_metadata_json = ? WHERE id = ?', [JSON.stringify({ sourceStopped: true }), id]);
    reserveImport(options.db, reservationId, id, reservationBytes(options.expectedSize));
    createImportToken(options.db, {
      tokenHash: tokenHash(capability),
      sessionId: id,
      ownerId: options.ownerId,
      expiresAt: session.expiresAt,
      maxBytes: options.expectedSize,
      allowedMethods: ['PATCH /imports/:id/upload', 'GET /imports/:id/status', 'POST /imports/:id/finalize', 'POST /imports/:id/abort'],
      consumedAt: null
    });
    return { session: getImportSession(options.db, id)! , capability };
  } catch (error) {
    try { releaseImportReservation(options.db, reservationId); } catch { /* best effort */ }
    try { options.db.run('DELETE FROM import_sessions WHERE id = ?', [id]); } catch { /* best effort */ }
    rmSync(join(root, 'tmp', 'imports', id), { recursive: true, force: true });
    throw error;
  }
}

export function getTransferSession(db: Database, id: string, ownerId: number, capabilitySessionId?: string): ImportSession {
  if (capabilitySessionId !== undefined && capabilitySessionId !== id) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
  const session = getImportSession(db, id, ownerId);
  if (!session) throw new WorldweaverError('IMPORT_NOT_FOUND', 'Import session not found');
  if (new Date(session.expiresAt) <= new Date()) throw new WorldweaverError('IMPORT_EXPIRED', 'Import session has expired');
  return session;
}

function decodeChecksum(value: string | undefined): string | null {
  if (!value) return null;
  if (/^[0-9a-f]{64}$/.test(value)) return value;
  const match = /^sha-256=(.+)$/.exec(value);
  if (!match) throw new WorldweaverError('IMPORT_CHUNK_INVALID', 'Chunk checksum is invalid');
  const decoded = Buffer.from(match[1], 'base64').toString('hex');
  if (!/^[0-9a-f]{64}$/.test(decoded)) throw new WorldweaverError('IMPORT_CHUNK_INVALID', 'Chunk checksum is invalid');
  return decoded;
}

export interface AppendChunkOptions {
  db: Database;
  root: string;
  id: string;
  ownerId: number;
  expectedOffset: number;
  body: ReadableStream<Uint8Array> | null;
  chunkChecksum?: string;
  capabilitySessionId?: string;
}

export async function appendImportChunk(options: AppendChunkOptions): Promise<ImportSession> {
  return withSessionLock(options.id, async () => {
    const session = getTransferSession(options.db, options.id, options.ownerId, options.capabilitySessionId);
    if (!['queued', 'transferring', 'paused', 'transfer_interrupted'].includes(session.state)) throw new WorldweaverError('IMPORT_STATE_INVALID', 'Import is not accepting transfer data');
    if (!Number.isSafeInteger(options.expectedOffset) || options.expectedOffset < 0) throw new WorldweaverError('IMPORT_CHUNK_INVALID', 'Upload offset is invalid');
    const checksum = decodeChecksum(options.chunkChecksum);
    const known = getImportChunk(options.db, options.id, options.expectedOffset);
    if (known && known.digest === checksum && known.offset + known.length === session.receivedOffset) return session;
    if (session.receivedOffset !== options.expectedOffset) throw new WorldweaverError('IMPORT_CHUNK_INVALID', 'Upload offset does not match');
    if (!options.body) throw new WorldweaverError('IMPORT_CHUNK_INVALID', 'Upload body is required');

    const path = stagingPath(options.root, options.id);
    mkdirSync(join(resolve(options.root, 'tmp', 'imports', options.id)), { recursive: true, mode: 0o700 });
    const handle = await open(path, 'a+');
    let written = 0;
    const hash = createHash('sha256');
    try {
      const current = (await handle.stat()).size;
      if (current > session.receivedOffset) await handle.truncate(session.receivedOffset);
      if (current < session.receivedOffset) throw new WorldweaverError('IMPORT_STAGING_FAILED', 'Staged upload is inconsistent');
      for await (const raw of options.body as unknown as AsyncIterable<Uint8Array>) {
        const chunk = Buffer.from(raw);
        written += chunk.length;
        if (written > IMPORT_TRANSFER_LIMITS.maxChunkBytes || session.receivedOffset + written > session.expectedSize!) throw new WorldweaverError('IMPORT_LIMIT_EXCEEDED', 'Upload chunk is too large');
        hash.update(chunk);
        await handle.write(chunk, 0, chunk.length, session.receivedOffset + written - chunk.length);
      }
      if (written === 0) throw new WorldweaverError('IMPORT_CHUNK_INVALID', 'Upload chunk is empty');
      const digest = hash.digest('hex');
      if (checksum && checksum !== digest) throw new WorldweaverError('IMPORT_CHUNK_CHECKSUM_MISMATCH', 'Upload chunk checksum does not match');
      await handle.sync();
      const result = updateImportOffset(options.db, options.id, options.expectedOffset, options.expectedOffset + written, digest);
      updateImportReservationUsage(options.db, session.reservationId!, { stagedBytes: result.receivedOffset });
      return result;
    } catch (error) {
      try { await handle.truncate(session.receivedOffset); } catch { /* best effort */ }
      throw error;
    } finally { await handle.close(); }
  });
}

export async function finalizeTransfer(options: ImportSessionAccessOptions & { root: string; capabilitySessionId?: string }): Promise<ImportSession> {
  return withSessionLock(options.id, async () => {
    const session = getTransferSession(options.db, options.id, options.ownerId, options.capabilitySessionId);
    if (session.state === 'verifying') return session;
    const path = stagingPath(options.root, options.id);
    const size = (await stat(path)).size;
    if (size !== session.expectedSize || session.receivedOffset !== session.expectedSize) throw new WorldweaverError('VALIDATION_FAILED', 'Upload is incomplete');
    const digest = await hashFile(path);
    if (session.expectedDigest && session.expectedDigest !== digest) throw new WorldweaverError('IMPORT_CHECKSUM_MISMATCH', 'Import archive checksum does not match');
    return finalizeImportSession(options.db, options.id, crypto.randomUUID(), digest);
  });
}

export interface ImportSessionAccessOptions { db: Database; id: string; ownerId: number; }

export async function abortTransfer(options: ImportSessionAccessOptions & { root: string; capabilitySessionId?: string }): Promise<ImportSession> {
  return withSessionLock(options.id, async () => {
    const session = getTransferSession(options.db, options.id, options.ownerId, options.capabilitySessionId);
    const result = cancelImportSession(options.db, options.id);
    if (session.reservationId) releaseImportReservation(options.db, session.reservationId);
    rmSync(join(resolve(options.root, 'tmp', 'imports', options.id)), { recursive: true, force: true });
    return result;
  });
}

export function capabilityFor(db: Database, token: string, ownerId?: number, sessionId?: string) {
  return getImportToken(db, tokenHash(token), ownerId, sessionId);
}
