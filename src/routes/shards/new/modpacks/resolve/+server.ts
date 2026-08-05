import { json } from '@sveltejs/kit';
import { getAppServices } from '$lib/server/composition';
import { resolveModpackUrl } from '$lib/server/use-cases/modpacks/resolve-url';
import { WorldweaverError } from '$lib/server/core/errors';

export async function GET({ url }) {
	try {
		const result = await resolveModpackUrl(url.searchParams.get('url') ?? '', getAppServices().catalogs);
		return json(result);
	} catch (error) {
		if (error instanceof WorldweaverError) {
			return json({ error: error.code, message: error.message }, { status: error.code === 'VALIDATION_FAILED' ? 400 : 502 });
		}
		throw error;
	}
}
