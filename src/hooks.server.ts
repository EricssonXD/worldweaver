import { createHash } from 'node:crypto';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { getSession, touchSession, deleteExpiredSessions } from '$lib/server/adapters/persistence/session-store';
import { ownerExists } from '$lib/server/adapters/persistence/owner-store';
import { SESSION_LAST_SEEN_INTERVAL_MS } from '$lib/shared/constants';
import { initialize } from '$lib/server/startup/init';
import type { Handle } from '@sveltejs/kit';

const PUBLIC_PATHS = ['/health', '/setup', '/login'];
let initialized = false;

function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export const handle: Handle = async ({ event, resolve }) => {
	// Run startup initialization once
	if (!initialized) {
		initialized = true;
		initialize();
	}
	const db = await getDatabaseSync();
	const { pathname } = event.url;
	const isPublic = PUBLIC_PATHS.some(p => pathname === p || pathname.startsWith(p + '/'));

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
