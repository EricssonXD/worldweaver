import { error } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { getImportSessionForOwner, serializeImportSession } from '$lib/server/use-cases/imports/sessions';

export function load({ params, locals }) {
  if (locals.ownerId === undefined) error(401, 'Authentication required');
  try {
    const session = getImportSessionForOwner({ db: getDatabaseSync(resolveRoot()), id: params.id, ownerId: locals.ownerId });
    return { session: serializeImportSession(session, 'owner') };
  } catch {
    error(404, 'Import session not found');
  }
}
