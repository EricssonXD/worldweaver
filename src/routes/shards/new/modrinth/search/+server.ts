import { json } from '@sveltejs/kit';
import { ModrinthCatalog } from '$lib/server/adapters/catalogs/modrinth';
import { WorldweaverError } from '$lib/server/core/errors';

const catalog = new ModrinthCatalog();

export async function GET({ url }) {
	const q = url.searchParams.get('q') ?? '';
	try {
		const results = await catalog.search(q, 10);
		return json(
			results.map((r) => ({
				projectId: r.projectId,
				slug: r.projectSlug,
				title: r.title,
				description: r.description
			}))
		);
	} catch (err) {
		if (err instanceof WorldweaverError) {
			return json({ error: err.code, message: err.message }, { status: 502 });
		}
		throw err;
	}
}
