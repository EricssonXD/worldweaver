import { json } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { ownerExists, createOwner } from '$lib/server/adapters/persistence/owner-store';
import { setupTokenStore } from '$lib/server/adapters/persistence/setup-token-store';
import { validateSetupToken, consumeSetupToken, sha256Hasher } from '$lib/server/use-cases/auth/setup';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { WorldweaverError } from '$lib/server/core/errors';

export async function POST({ request }) {
	try {
		const body = await request.json();
		const { token, username, password } = body;

		if (!token || !username || !password) {
			return json({ message: 'Token, username, and password are required' }, { status: 400 });
		}

		const db = getDatabaseSync();

		if (ownerExists(db)) {
			return json({ message: 'Owner already exists' }, { status: 403 });
		}

		const root = resolveRoot();

		validateSetupToken({ root, store: setupTokenStore, hasher: sha256Hasher }, token);

		const passwordHash = await Bun.password.hash(password, {
			algorithm: 'argon2id',
			memoryCost: 65536,
			timeCost: 3
		});

		createOwner(db, username.trim(), passwordHash);
		consumeSetupToken({ root, store: setupTokenStore, hasher: sha256Hasher });

		return json({ success: true }, { status: 200 });
	} catch (err) {
		if (err instanceof WorldweaverError) {
			return json({ message: err.message }, { status: 400 });
		}
		return json({ message: 'Setup failed' }, { status: 500 });
	}
}
