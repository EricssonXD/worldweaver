import { json } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot, ensureDirectories } from '$lib/server/adapters/filesystem/root';
import { ownerExists } from '$lib/server/adapters/persistence/owner-store';

export async function GET() {
	const health: Record<string, unknown> = {
		status: 'ok',
		timestamp: new Date().toISOString()
	};

	try {
		const root = resolveRoot();
		ensureDirectories(root);
		health.root = root;

		const db = await getDatabaseSync(root);
		db.run('SELECT 1');
		health.database = 'ok';

		health.setupComplete = ownerExists(db);
	} catch (err) {
		health.status = 'degraded';
		health.error = err instanceof Error ? err.message : String(err);
	}

	return json(health, {
		status: health.status === 'ok' ? 200 : 503
	});
}
