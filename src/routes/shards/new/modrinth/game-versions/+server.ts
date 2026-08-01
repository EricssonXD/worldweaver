import { json } from '@sveltejs/kit';
import { ModrinthCatalog } from '$lib/server/adapters/catalogs/modrinth';
import { WorldweaverError } from '$lib/server/core/errors';

const catalog = new ModrinthCatalog();

export async function GET() {
	try {
		const versions = await catalog.getGameVersions();
		return json({ versions });
	} catch (err) {
		if (err instanceof WorldweaverError) {
			return json({ error: err.code, message: err.message }, { status: 502 });
		}
		throw err;
	}
}
