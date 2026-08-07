import { json } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { createSameHostImportSession, listImportSources } from '$lib/server/use-cases/imports/sessions';
import { createTransferSession } from '$lib/server/use-cases/imports/transfer';
import { WorldweaverError } from '$lib/server/core/errors';

function safeError(error: unknown): { status: number; body: { code: string; message: string } } {
	if (error instanceof WorldweaverError) {
		const messages: Record<string, string> = {
			VALIDATION_FAILED: error.message,
			IMPORT_ARCHIVE_PATH_FORBIDDEN: 'Import source name is invalid',
			IMPORT_NOT_FOUND: 'Import source not found',
			IMPORT_STAGING_FAILED: 'Import source could not be staged',
			IMPORT_SOURCE_CHANGED: 'Import source changed while it was being staged',
			IMPORT_CHECKSUM_MISMATCH: 'Import archive checksum does not match',
			IMPORT_LIMIT_EXCEEDED: 'Import archive is too large',
			IMPORT_DISK_SPACE: 'Insufficient disk space for import',
			IMPORT_ALREADY_ACTIVE: 'Another import is already active',
			IMPORT_RESERVATION_CONFLICT: 'Import disk reservation is unavailable'
		};
		return { status: error.code === 'IMPORT_NOT_FOUND' ? 404 : error.code === 'IMPORT_ALREADY_ACTIVE' ? 409 : 400, body: { code: error.code, message: messages[error.code] ?? 'Import could not be created' } };
	}
	return { status: 500, body: { code: 'INTERNAL_ERROR', message: 'Import could not be created' } };
}

export function GET() {
	return json({ sources: listImportSources(resolveRoot()) });
}

export async function POST({ request, locals }) {
	if (locals.ownerId === undefined) return json({ code: 'AUTH_REQUIRED', message: 'Authentication required' }, { status: 401 });
	let body: Record<string, unknown>;
	try {
		body = await request.json() as Record<string, unknown>;
	} catch {
		return json({ code: 'VALIDATION_FAILED', message: 'A JSON request body is required' }, { status: 400 });
	}
	const sourceName = body.sourceName ?? body.name;
	try {
		const root = resolveRoot();
		const db = getDatabaseSync(root);
		if (sourceName === undefined && (body.sourceMode === 'browser_upload' || body.sourceMode === 'remote_cli')) {
			const transfer = createTransferSession({
				db,
				root,
				ownerId: locals.ownerId,
				sourceMode: body.sourceMode,
				sourceStopped: body.sourceStopped === true,
				expectedSize: body.expectedSize as number,
				expectedDigest: typeof body.expectedDigest === 'string' ? body.expectedDigest : undefined
			});
			const { stagingPath: _stagingPath, ...safeSession } = transfer.session;
			return json({ session: safeSession, capability: transfer.capability }, { status: 201 });
		}
		const session = await createSameHostImportSession({
			db,
			root,
			ownerId: locals.ownerId,
			sourceName: sourceName as string,
			sourceStopped: body.sourceStopped === true,
			expectedSize: typeof body.expectedSize === 'number' ? body.expectedSize : undefined,
			expectedDigest: typeof body.expectedDigest === 'string' ? body.expectedDigest : undefined
		});
		const { stagingPath: _stagingPath, ...safeSession } = session;
		return json({ session: safeSession }, { status: 201 });
	} catch (error) {
		const mapped = safeError(error);
		return json(mapped.body, { status: mapped.status });
	}
}
