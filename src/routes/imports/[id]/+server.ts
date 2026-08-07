import { json } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { getAppServices } from '$lib/server/composition';
import {
	attachImportSession,
	cancelOwnedImportSession,
	deleteOwnedImportSession,
	getImportSessionForOwner,
	reviewImportSession
} from '$lib/server/use-cases/imports/sessions';
import { WorldweaverError } from '$lib/server/core/errors';

function safeError(error: unknown): { status: number; body: { code: string; message: string } } {
	if (error instanceof WorldweaverError) {
		const messages: Record<string, string> = {
			VALIDATION_FAILED: error.message,
			IMPORT_NOT_FOUND: 'Import session not found',
			IMPORT_STATE_INVALID: 'Import session is not ready for that action',
			IMPORT_TARGET_UNSUPPORTED: 'Selected import target is unsupported',
			IMPORT_TARGET_INCOMPATIBLE: 'Selected import target is incompatible',
			IMPORT_LOADER_UNVERIFIED: 'Selected import target loader could not be verified',
			SHARD_ALREADY_EXISTS: 'The selected shard slug is already in use',
			DRIVER_NOT_FOUND: 'Selected import target is unsupported'
		};
		return {
			status: error.code === 'IMPORT_NOT_FOUND' ? 404 : error.code === 'IMPORT_STATE_INVALID' || error.code === 'SHARD_ALREADY_EXISTS' ? 409 : 400,
			body: { code: error.code, message: messages[error.code] ?? 'Import action could not be completed' }
		};
	}
	return { status: 500, body: { code: 'INTERNAL_ERROR', message: 'Import action could not be completed' } };
}

function owner(locals: App.Locals): number | null {
	return locals.ownerId === undefined ? null : locals.ownerId;
}

function publicSession(session: Awaited<ReturnType<typeof getImportSessionForOwner>>) {
	const { stagingPath: _stagingPath, ...safe } = session;
	return safe;
}

export function GET({ params, locals }) {
	const ownerId = owner(locals);
	if (ownerId === null) return json({ code: 'AUTH_REQUIRED', message: 'Authentication required' }, { status: 401 });
	try {
		const root = resolveRoot();
		return json({ session: publicSession(getImportSessionForOwner({ db: getDatabaseSync(root), id: params.id, ownerId })) });
	} catch (error) {
		const mapped = safeError(error);
		return json(mapped.body, { status: mapped.status });
	}
}

export async function POST({ params, request, locals }) {
	const ownerId = owner(locals);
	if (ownerId === null) return json({ code: 'AUTH_REQUIRED', message: 'Authentication required' }, { status: 401 });
	let body: Record<string, unknown>;
	try { body = await request.json() as Record<string, unknown>; } catch { return json({ code: 'VALIDATION_FAILED', message: 'A JSON request body is required' }, { status: 400 }); }

	try {
		const root = resolveRoot();
		const db = getDatabaseSync(root);
		const action = typeof body.action === 'string' ? body.action : body.confirm === true ? 'attach' : 'review';
		if (action === 'cancel') {
			return json({ session: publicSession(cancelOwnedImportSession({ db, root, id: params.id, ownerId })) });
		}
		if (action === 'delete') {
			deleteOwnedImportSession({ db, root, id: params.id, ownerId });
			return json({ ok: true });
		}
		const services = getAppServices();
		if (action === 'review') {
			const reviewedTarget = body.reviewedTarget ?? body.target ?? body;
			return json({ session: publicSession(reviewImportSession({ db, id: params.id, ownerId, registry: services.drivers, reviewedTarget })) });
		}
		if (action !== 'attach' && action !== 'finalize' && action !== 'confirm') {
			return json({ code: 'VALIDATION_FAILED', message: 'Unknown import action' }, { status: 400 });
		}
		const session = await attachImportSession({
			db,
			root,
			id: params.id,
			ownerId,
			registry: services.drivers,
			catalog: services.catalog,
			sourceStopped: body.sourceStopped === true,
			includePaths: body.includePaths ?? body.include,
			includeConfirmed: body.includeConfirmed === true || body.includeWarningConfirmed === true || body.confirmInclude === true,
			startChoice: body.startChoice,
			confirm: body.confirm === true
		});
		return json({ session: publicSession(session.session), operationId: session.operationId, shardId: session.shardId, shardSlug: session.shardSlug }, { status: 202 });
	} catch (error) {
		const mapped = safeError(error);
		return json(mapped.body, { status: mapped.status });
	}
}
