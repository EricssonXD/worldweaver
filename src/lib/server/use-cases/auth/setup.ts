import { randomBytes, createHash } from 'node:crypto';
import { WorldweaverError } from '$lib/server/core/errors';
import { SETUP_TOKEN_BYTES } from '$lib/shared/constants';
import type { SetupTokenStore } from '$lib/server/adapters/persistence/setup-token-store';

export interface TokenGenerator {
	generateToken(): string;
	hashToken(token: string): string;
}

export const sha256Hasher: TokenGenerator = {
	generateToken(): string {
		return randomBytes(SETUP_TOKEN_BYTES)
			.toString('base64url');
	},

	hashToken(token: string): string {
		return createHash('sha256').update(token).digest('hex');
	}
};

export interface SetupConfig {
	root: string;
	store: SetupTokenStore;
	hasher?: TokenGenerator;
}

export function generateSetupToken(config: SetupConfig): string {
	const h = config.hasher ?? sha256Hasher;
	const token = h.generateToken();
	const hash = h.hashToken(token);
	config.store.writeHash(config.root, hash);
	return token;
}

export function validateSetupToken(config: SetupConfig, token: string): void {
	const h = config.hasher ?? sha256Hasher;
	const storedHash = config.store.readHash(config.root);

	if (!storedHash) {
		throw new WorldweaverError('SETUP_TOKEN_INVALID', 'No setup token found. Owner may already exist or token was never generated.');
	}

	const tokenHash = h.hashToken(token);

	if (!cryptoTimingSafeEqual(tokenHash, storedHash)) {
		throw new WorldweaverError('SETUP_TOKEN_INVALID', 'Invalid setup token');
	}
}

export function consumeSetupToken(config: SetupConfig): void {
	config.store.deleteHash(config.root);
}

function cryptoTimingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) {
		// Don't leak length difference — just return false
		let result = a.length ^ b.length;
		for (let i = 0; i < Math.max(a.length, b.length); i++) {
			result |= (a.charCodeAt(i) ?? 0) ^ (b.charCodeAt(i) ?? 0);
		}
		return result === 0;
	}

	let result = 0;
	for (let i = 0; i < a.length; i++) {
		result |= a.charCodeAt(i) ^ b.charCodeAt(i);
	}
	return result === 0;
}
