import { json } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { abortTransfer } from '$lib/server/use-cases/imports/transfer';
import { _transferError } from '../upload/+server';

export async function POST({ params, locals }) {
  if (locals.ownerId === undefined) return json({ code: 'AUTH_REQUIRED', message: 'Authentication required' }, { status: 401 });
  try {
    const root = resolveRoot();
    const session = await abortTransfer({ db: getDatabaseSync(root), root, id: params.id, ownerId: locals.ownerId, capabilitySessionId: locals.importCapabilitySessionId });
    const { stagingPath: _stagingPath, ...safe } = session;
    return json({ session: safe });
  } catch (error) {
    return _transferError(error);
  }
}
