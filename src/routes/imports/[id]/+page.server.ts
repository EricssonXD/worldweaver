import { error } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { getAppServices } from '$lib/server/composition';
import { getImportSessionForOwner, serializeImportSession } from '$lib/server/use-cases/imports/sessions';
import { IMPORT_MINECRAFT_DRIVER_IDS } from '$lib/shared/constants';

export function load({ params, locals }) {
  if (locals.ownerId === undefined) error(401, 'Authentication required');
  try {
    const session = getImportSessionForOwner({ db: getDatabaseSync(resolveRoot()), id: params.id, ownerId: locals.ownerId });
    const drivers = getAppServices().drivers.getAll()
      .filter((driver) => IMPORT_MINECRAFT_DRIVER_IDS.includes(driver.id as (typeof IMPORT_MINECRAFT_DRIVER_IDS)[number]))
      .map((driver) => ({ id: driver.id, displayName: driver.displayName }));
    return { session: serializeImportSession(session, 'owner'), drivers };
  } catch {
    error(404, 'Import session not found');
  }
}
