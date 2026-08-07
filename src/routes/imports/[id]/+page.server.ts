import { error } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { getImportSessionForOwner } from '$lib/server/use-cases/imports/sessions';

export function load({ params, locals }) {
  if (locals.ownerId === undefined) error(401, 'Authentication required');
  try {
    const session = getImportSessionForOwner({ db: getDatabaseSync(resolveRoot()), id: params.id, ownerId: locals.ownerId });
    const { stagingPath: _stagingPath, ...safe } = session;
    return { session: safe };
  } catch {
    error(404, 'Import session not found');
  }
}
