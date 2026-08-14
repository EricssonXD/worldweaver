import { json } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { getTransferSession } from '$lib/server/use-cases/imports/transfer';
import { serializeImportSession } from '$lib/server/use-cases/imports/sessions';
import { _transferError } from '../upload/+server';

export function GET({ params, locals }) {
  if (locals.ownerId === undefined) return json({ code: 'AUTH_REQUIRED', message: 'Authentication required' }, { status: 401 });
  try {
    const root = resolveRoot();
    const session = getTransferSession(getDatabaseSync(root), params.id, locals.ownerId, locals.importCapabilitySessionId);
    return json({ session: serializeImportSession(session, 'capability') });
  } catch (error) {
    return _transferError(error);
  }
}
