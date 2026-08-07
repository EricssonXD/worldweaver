import { json } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { finalizeTransfer } from '$lib/server/use-cases/imports/transfer';
import { _transferError } from '../upload/+server';

export async function POST({ params, locals }) {
  if (locals.ownerId === undefined) return json({ code: 'AUTH_REQUIRED', message: 'Authentication required' }, { status: 401 });
  try {
    const root = resolveRoot();
    const session = await finalizeTransfer({ db: getDatabaseSync(root), root, id: params.id, ownerId: locals.ownerId, capabilitySessionId: locals.importCapabilitySessionId });
    return json({ id: session.id, offset: session.receivedOffset, size: session.expectedSize, digest: session.expectedDigest, state: session.state }, { status: 202 });
  } catch (error) {
    return _transferError(error);
  }
}
