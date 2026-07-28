import { hash } from '@node-rs/argon2';
import { fail } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { ownerExists, createOwner } from '$lib/server/adapters/persistence/owner-store';
import { setupTokenStore } from '$lib/server/adapters/persistence/setup-token-store';
import { validateSetupToken, consumeSetupToken, sha256Hasher } from '$lib/server/use-cases/auth/setup';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { WorldweaverError } from '$lib/server/core/errors';

export const actions = {
	default: async ({ request }) => {
		const data = await request.formData();
		const token = data.get('token') as string;
		const username = data.get('username') as string;
		const password = data.get('password') as string;

		if (!token || !username || !password) {
			return fail(400, { message: 'Token, username, and password are required' });
		}

		try {
			const db = getDatabaseSync();

			if (ownerExists(db)) {
				return fail(403, { message: 'Owner already exists' });
			}

			const root = resolveRoot();
			validateSetupToken({ root, store: setupTokenStore, hasher: sha256Hasher }, token);

			const passwordHash = await hash(password, {
				// ponytail: hardcoded Argon2id (2), use Algorithm.Argon2id if verbatimModuleSyntax relaxed
				algorithm: 2 as const,
				memoryCost: 65536,
				timeCost: 3
			});

			createOwner(db, username.trim(), passwordHash);
			consumeSetupToken({ root, store: setupTokenStore, hasher: sha256Hasher });

			return { success: true };
		} catch (err) {
			if (err instanceof WorldweaverError) {
				return fail(400, { message: err.message });
			}
			return fail(500, { message: 'Setup failed' });
		}
	}
};
