import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { listImportSources, listOwnedImportSessions } from '$lib/server/use-cases/imports/sessions';

export function load({ locals }) {
  const root = resolveRoot();
  const db = getDatabaseSync(root);
  const sessions = listOwnedImportSessions(db, locals.ownerId!);
  return {
    sources: listImportSources(root),
    sessions: sessions.map(({ stagingPath: _stagingPath, ...session }) => session)
  };
}
