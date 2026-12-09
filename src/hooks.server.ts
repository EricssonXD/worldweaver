import { createHash } from 'node:crypto';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { getSession, touchSession, deleteExpiredSessions } from '$lib/server/adapters/persistence/session-store';
import { getImportToken } from '$lib/server/adapters/persistence/import-store';
import { ownerExists } from '$lib/server/adapters/persistence/owner-store';
import { SESSION_LAST_SEEN_INTERVAL_MS } from '$lib/shared/constants';
import { initialize } from '$lib/server/startup/init';
import type { Handle } from '@sveltejs/kit';
import { isTerminalSocketEnabled } from '$lib/server/terminal/config';
import { handleTerminalSocket, initializeTerminalSocket, terminalSocketWebsocket } from '$lib/server/terminal/socket';
import { requestProtocol, validateRequestOrigin } from '$lib/shared/origins';

const PUBLIC_PATHS = ['/health', '/setup', '/login'];
let initialized = false;

function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

function capabilitySessionId(method: string, pathname: string): string | null {
	const patterns: Array<[string, RegExp]> = [
		['PATCH', /^\/imports\/([^/]+)\/upload$/],
		['GET', /^\/imports\/([^/]+)\/status$/],
		['POST', /^\/imports\/([^/]+)\/finalize$/],
		['POST', /^\/imports\/([^/]+)\/abort$/]
	];
	for (const [allowedMethod, pattern] of patterns) {
		if (method === allowedMethod) return pattern.exec(pathname)?.[1] ?? null;
	}
	return null;
}

function capabilityError(message: string, status = 401): Response {
	return new Response(JSON.stringify({ code: 'IMPORT_CAPABILITY_INVALID', message }), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

export const websocket = isTerminalSocketEnabled() ? terminalSocketWebsocket : undefined;
export const init = async () => {
	if (isTerminalSocketEnabled()) await initializeTerminalSocket();
};

export const handle: Handle = async ({ event, resolve }) => {
	if (event.url.pathname !== '/health') {
		const originError = validateRequestOrigin(event.request, event.url);
		if (originError) return originError;
	}

	// Run startup initialization once, before the terminal socket: its auth reads the migrated sessions table.
	if (!initialized) {
		initialized = true;
		initialize();
	}

	if (isTerminalSocketEnabled() && event.url.pathname.startsWith('/socket.io/')) {
		const platform = event.platform as { server?: Bun.Server<any>; request?: Request } | undefined;
		// Bun requires the original request object for server.upgrade(); SvelteKit clones event.request.
		const isUpgrade = event.request.headers.get('upgrade')?.toLowerCase() === 'websocket';
		return handleTerminalSocket(isUpgrade ? (platform?.request ?? event.request) : event.request, platform?.server);
	}

	const db = await getDatabaseSync();
	const { pathname } = event.url;
	const isPublic = PUBLIC_PATHS.some(p => pathname === p || pathname.startsWith(p + '/'));
	const authorization = event.request.headers.get('authorization');
	if (authorization?.startsWith('Bearer ')) {
		const sessionId = capabilitySessionId(event.request.method.toUpperCase(), pathname);
		if (isPublic || !sessionId || event.url.searchParams.size > 0) return capabilityError('Capability is not valid for this route', 403);
		if (requestProtocol(event.request, event.url) !== 'https' && !['localhost', '127.0.0.1', '::1'].includes(event.url.hostname)) return capabilityError('Capability requests require HTTPS', 400);
		const token = authorization.slice('Bearer '.length).trim();
		if (!token || token.length > 256) return capabilityError('Capability is invalid');
		const record = getImportToken(db, hashToken(token), undefined, sessionId);
		if (!record || new Date(record.expiresAt) <= new Date()) return capabilityError('Capability is invalid or expired');
		event.locals.ownerId = record.ownerId;
		event.locals.importCapabilitySessionId = sessionId;
		return resolve(event);
	}

	if (isPublic) {
		if (pathname.startsWith('/setup') && ownerExists(db)) {
			return new Response('Setup already completed', { status: 403 });
		}
		return resolve(event);
	}

	const sessionCookie = event.cookies.get('session');
	if (!sessionCookie) {
		if (event.request.headers.get('accept')?.includes('json')) {
			return new Response(JSON.stringify({ error: 'AUTH_REQUIRED', message: 'Authentication required' }), {
				status: 401,
				headers: { 'content-type': 'application/json' }
			});
		}
		return new Response(null, {
			status: 303,
			headers: { location: '/login' }
		});
	}

	const idHash = hashToken(sessionCookie);
	const session = getSession(db, idHash);

	if (!session) {
		event.cookies.delete('session', { path: '/' });
		return new Response(null, {
			status: 303,
			headers: { location: '/login' }
		});
	}

	const expiresAt = new Date(session.expires_at);
	if (expiresAt <= new Date()) {
		event.cookies.delete('session', { path: '/' });
		return new Response(null, {
			status: 303,
			headers: { location: '/login' }
		});
	}

	const lastSeen = new Date(session.last_seen_at);
	if (Date.now() - lastSeen.getTime() > SESSION_LAST_SEEN_INTERVAL_MS) {
		touchSession(db, idHash);
	}

	event.locals.ownerId = session.owner_id;

	if (Math.random() < 0.01) {
		deleteExpiredSessions(db);
	}

	return resolve(event);
};
