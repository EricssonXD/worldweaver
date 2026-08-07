import { json } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { appendImportChunk } from '$lib/server/use-cases/imports/transfer';
import { WorldweaverError } from '$lib/server/core/errors';

export async function PATCH({ params, request, locals }) {
  if (locals.ownerId === undefined) return json({ code: 'AUTH_REQUIRED', message: 'Authentication required' }, { status: 401 });
  if (!request.body) return json({ code: 'IMPORT_CHUNK_INVALID', message: 'Upload body is required' }, { status: 400 });
  try {
    const root = resolveRoot();
    const session = await appendImportChunk({
      db: getDatabaseSync(root),
      root,
      id: params.id,
      ownerId: locals.ownerId,
      expectedOffset: Number(request.headers.get('Upload-Offset')),
      body: request.body,
      chunkChecksum: request.headers.get('Upload-Checksum') ?? undefined,
      capabilitySessionId: locals.importCapabilitySessionId
    });
    return json({ id: session.id, offset: session.receivedOffset, size: session.expectedSize, state: session.state });
  } catch (error) {
    return _transferError(error);
  }
}

export function _transferError(error: unknown): Response {
  if (error instanceof WorldweaverError) {
    const messages: Record<string, string> = {
      IMPORT_NOT_FOUND: 'Import session not found',
      IMPORT_EXPIRED: 'Import session has expired',
      IMPORT_CHUNK_INVALID: 'Upload chunk is invalid',
      IMPORT_CHUNK_CHECKSUM_MISMATCH: 'Upload chunk checksum does not match',
      IMPORT_LIMIT_EXCEEDED: 'Upload exceeds the import size limit',
      IMPORT_STATE_INVALID: 'Import session is not accepting data',
      IMPORT_STAGING_FAILED: 'Staged upload is unavailable',
      VALIDATION_FAILED: error.message
    };
    const status = error.code === 'IMPORT_NOT_FOUND' ? 404 : error.code === 'IMPORT_EXPIRED' ? 410 : error.code === 'IMPORT_STATE_INVALID' ? 409 : 400;
    return json({ code: error.code, message: messages[error.code] ?? 'Import transfer failed' }, { status });
  }
  return json({ code: 'INTERNAL_ERROR', message: 'Import transfer failed' }, { status: 500 });
}
