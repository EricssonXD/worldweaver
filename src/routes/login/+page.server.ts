import { verify } from '@node-rs/argon2';
import { fail } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { getOwnerByUsername, ownerExists } from '$lib/server/adapters/persistence/owner-store';
import { createSession } from '$lib/server/adapters/persistence/session-store';
import { hashSessionToken, authenticateLogin } from '$lib/server/use-cases/auth/login';
import { WorldweaverError } from '$lib/server/core/errors';

export const actions = {
	default: async ({ request, getClientAddress, cookies, url }) => {
		const data = await request.formData();
		const username = data.get('username') as string;
		const password = data.get('password') as string;

		if (!username || !password) {
			return fail(400, { message: 'Username and password are required' });
		}

		try {
			const db = getDatabaseSync();

			if (!ownerExists(db)) {
				return fail(403, { message: 'No owner account exists. Complete setup first.' });
			}

			const result = await authenticateLogin(
				{
					verifyPassword: async (pw, hash) => verify(hash, pw),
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

			cookies.set('session', result.sessionToken, {
				path: '/',
				httpOnly: true,
				secure: url.protocol === 'https:',
				sameSite: 'strict',
				maxAge: 30 * 24 * 60 * 60
			});

			return { success: true };
		} catch (err) {
			if (err instanceof WorldweaverError) {
				return fail(401, { message: err.message });
			}
			return fail(500, { message: 'Login failed' });
		}
	}
};
