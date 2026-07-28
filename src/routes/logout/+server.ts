import { redirect } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { deleteSession } from '$lib/server/adapters/persistence/session-store';
import { createHash } from 'node:crypto';

export async function POST({ cookies }) {
	const sessionCookie = cookies.get('session');
	if (sessionCookie) {
		const db = await getDatabaseSync();
		const idHash = createHash('sha256').update(sessionCookie).digest('hex');
		deleteSession(db, idHash);
		cookies.delete('session', { path: '/' });
	}

	throw redirect(303, '/login');
}
