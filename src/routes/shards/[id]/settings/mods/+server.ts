import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { browseExtraMods, changeExtraMods, installedMods } from '$lib/server/operations/extra-mods';
import { readBoundedBody } from '$lib/server/adapters/runtime/bounded-body';
import { MAX_EXTRA_MOD_BYTES } from '$lib/server/core/extra-mods';
import { WorldweaverError } from '$lib/server/core/errors';

function modError(error: unknown) {
	if (!(error instanceof WorldweaverError)) {
		console.error('[shard.extra_mod]', error);
		return json({ code: 'INTERNAL_ERROR', message: 'Could not change extra mods' }, { status: 500 });
	}
	const status = ({ SHARD_NOT_FOUND: 404, FILE_NOT_FOUND: 404, FILE_ALREADY_EXISTS: 409, SHARD_BUSY: 409,
		SHARD_STATE_CONFLICT: 409, IMPORT_LEASE_CONFLICT: 409, DOCKER_UNAVAILABLE: 503,
		CATALOG_UNAVAILABLE: 503, CATALOG_RESPONSE_INVALID: 502 } as Record<string, number>)[error.code] ?? 400;
	if (error.code === 'PATH_SYMLINK_ESCAPE') return json({ code: error.code, message: 'Managed mod paths cannot contain symbolic links' }, { status });
	return json(error.toSafe(), { status });
}

export const GET: RequestHandler = async ({ params, url }) => {
	try { return json(url.searchParams.has('installed') ? installedMods(params.id) : await browseExtraMods(params.id, url.searchParams), { headers: { 'cache-control': 'no-store' } }); }
	catch (error) { return modError(error); }
};

export const POST: RequestHandler = async ({ params, request, locals }) => {
	if (locals.ownerId === undefined) return json({ code: 'AUTH_REQUIRED', message: 'Authentication required' }, { status: 401 });
	try {
		const type = request.headers.get('content-type') ?? '';
		const limit = type.toLowerCase().startsWith('multipart/form-data;') ? MAX_EXTRA_MOD_BYTES + 64 * 1024 : 8192;
		const tooLarge = new WorldweaverError('VALIDATION_FAILED', 'Mod request is too large or timed out (15 MiB per JAR)');
		if (Number(request.headers.get('content-length')) > limit) throw tooLarge;
		const raw = await readBoundedBody(request.body, limit, AbortSignal.timeout(30_000), tooLarge);
		let form: FormData;
		try { form = await new Response(raw, { headers: { 'content-type': type } }).formData(); }
		catch { throw new WorldweaverError('VALIDATION_FAILED', 'Could not read mod form'); }
		return json(await changeExtraMods(params.id, form));
	} catch (error) { return modError(error); }
};
