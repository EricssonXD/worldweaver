import { json } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { getOwnerByUsername, ownerExists } from '$lib/server/adapters/persistence/owner-store';
import { createSession } from '$lib/server/adapters/persistence/session-store';
import { hashSessionToken, authenticateLogin } from '$lib/server/use-cases/auth/login';
import { WorldweaverError } from '$lib/server/core/errors';

export async function POST({ request, getClientAddress }) {
	try {
		const body = await request.json();
		const { username, password } = body;

		if (!username || !password) {
			return json({ message: 'Username and password are required' }, { status: 400 });
		}

		const db = getDatabaseSync();

		if (!ownerExists(db)) {
			return json({ message: 'No owner account exists. Complete setup first.' }, { status: 403 });
		}

		const result = await authenticateLogin(
			{
				verifyPassword: async (pw, hash) => Bun.password.verify(pw, hash),
				hashToken: hashSessionToken,
				getOwnerByUsername: (name) => {
					const row = getOwnerByUsername(db, name);
					return row ? { id: row.id, password_hash: row.password_hash } : null;
				},
				createSession: (idHash, ownerId, expiresAt) => {
					createSession(db, idHash, ownerId, expiresAt);
				}
			},
			username,
			password,
			getClientAddress()
		);

		const response = json({ success: true });
		response.headers.set(
			'set-cookie',
			`session=${result.sessionToken}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${30 * 24 * 60 * 60}`
		);

		return response;
	} catch (err) {
		if (err instanceof WorldweaverError) {
			return json({ message: err.message }, { status: 401 });
		}
		return json({ message: 'Login failed' }, { status: 500 });
	}
}
