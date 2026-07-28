import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { existsSync, rmSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { sha256Hasher, generateSetupToken, validateSetupToken, consumeSetupToken } from '../../../src/lib/server/use-cases/auth/setup';
import { setupTokenStore } from '../../../src/lib/server/adapters/persistence/setup-token-store';
import { generateSessionToken, hashSessionToken, authenticateLogin, resetRateLimit } from '../../../src/lib/server/use-cases/auth/login';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

const TEST_ROOT = '/tmp/worldweaver-test-auth';

function cleanRoot() {
	rmSync(TEST_ROOT, { recursive: true, force: true });
	mkdirSync(TEST_ROOT, { recursive: true });
}

describe('sha256Hasher', () => {
	it('generateToken returns a base64url string', () => {
		const token = sha256Hasher.generateToken();
		expect(token).toBeTruthy();
		expect(typeof token).toBe('string');
		// base64url chars: A-Z, a-z, 0-9, -, _, no padding
		expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
	});

	it('hashToken returns a hex string', () => {
		const hash = sha256Hasher.hashToken('test-token');
		expect(hash).toMatch(/^[a-f0-9]{64}$/);
	});

	it('same token produces same hash', () => {
		const h1 = sha256Hasher.hashToken('same-token');
		const h2 = sha256Hasher.hashToken('same-token');
		expect(h1).toBe(h2);
	});

	it('different tokens produce different hashes', () => {
		const h1 = sha256Hasher.hashToken('token-a');
		const h2 = sha256Hasher.hashToken('token-b');
		expect(h1).not.toBe(h2);
	});

	it('generated tokens have sufficient entropy (>20 chars)', () => {
		const token = sha256Hasher.generateToken();
		expect(token.length).toBeGreaterThan(20);
	});
});

describe('setup token lifecycle', () => {
	beforeEach(() => cleanRoot());
	afterEach(() => cleanRoot());

	it('generateSetupToken writes hash to file', () => {
		const token = generateSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher });
		expect(token).toBeTruthy();
		const filePath = join(TEST_ROOT, 'secrets/setup-token.sha256');
		expect(existsSync(filePath)).toBe(true);
		const stored = readFileSync(filePath, 'utf-8').trim();
		expect(stored).toMatch(/^[a-f0-9]{64}$/);
	});

	it('validateSetupToken accepts the generated token', () => {
		const token = generateSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher });
		expect(() => validateSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher }, token)).not.toThrow();
	});

	it('validateSetupToken rejects wrong token', () => {
		generateSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher });
		expect(() => validateSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher }, 'wrong-token')).toThrow(WorldweaverError);
	});

	it('consumeSetupToken removes the file', () => {
		generateSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher });
		consumeSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher });
		const filePath = join(TEST_ROOT, 'secrets/setup-token.sha256');
		expect(existsSync(filePath)).toBe(false);
	});

	it('validateSetupToken fails after token is consumed', () => {
		const token = generateSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher });
		consumeSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher });
		expect(() => validateSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher }, token)).toThrow(WorldweaverError);
	});

	it('generates different tokens on each call', () => {
		const t1 = generateSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher });
		consumeSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher });
		const t2 = generateSetupToken({ root: TEST_ROOT, store: setupTokenStore, hasher: sha256Hasher });
		expect(t1).not.toBe(t2);
	});
});

describe('session token', () => {
	it('generateSessionToken returns base64url', () => {
		const token = generateSessionToken();
		expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
	});

	it('hashSessionToken returns SHA-256 hex', () => {
		const hash = hashSessionToken('test-session');
		expect(hash).toMatch(/^[a-f0-9]{64}$/);
	});

	it('generated sessions are different each time', () => {
		const t1 = generateSessionToken();
		const t2 = generateSessionToken();
		expect(t1).not.toBe(t2);
	});
});

describe('login rate limiting', () => {
	it('resets after resetRateLimit', () => {
		// Verify the function exists and doesn't throw
		resetRateLimit('user', '127.0.0.1');
	});

	it('authenticateLogin throws on missing credentials', async () => {
		await expect(
			authenticateLogin(
				{
					verifyPassword: async () => false,
					hashToken: (t: string) => t,
					getOwnerByUsername: () => null,
					createSession: () => {}
				},
				'',
				'',
				'127.0.0.1'
			)
		).rejects.toThrow(WorldweaverError);
	});

	it('authenticateLogin rejects invalid credentials', async () => {
		await expect(
			authenticateLogin(
				{
					verifyPassword: async () => false,
					hashToken: (t: string) => t,
					getOwnerByUsername: () => ({ id: 1, password_hash: 'hash' }),
					createSession: () => {}
				},
				'admin',
				'wrong-password',
				'127.0.0.1'
			)
		).rejects.toThrow('Invalid username or password');
	});

	it('authenticateLogin succeeds with valid credentials', async () => {
		const sessions: Array<{ idHash: string; ownerId: number; expiresAt: string }> = [];
		const result = await authenticateLogin(
			{
				verifyPassword: async (pw, hash) => pw === 'correct-password' && hash === 'hash',
				hashToken: (t: string) => `hashed:${t}`,
				getOwnerByUsername: () => ({ id: 1, password_hash: 'hash' }),
				createSession: (idHash, ownerId, expiresAt) => {
					sessions.push({ idHash, ownerId, expiresAt });
				}
			},
			'admin',
			'correct-password',
			'127.0.0.1'
		);
		expect(result.sessionToken).toBeTruthy();
		expect(result.expiresAt).toBeTruthy();
		expect(sessions.length).toBe(1);
		expect(sessions[0].ownerId).toBe(1);
	});

	it('rate limits after too many attempts', async () => {
		const deps = {
			verifyPassword: async () => false,
			hashToken: (t: string) => t,
			getOwnerByUsername: () => ({ id: 1, password_hash: 'hash' }),
			createSession: () => {}
		};

		// Use the same IP to trigger rate limiting
		const ip = '10.0.0.1';

		// Exhaust attempts
		for (let i = 0; i < 5; i++) {
			await expect(
				authenticateLogin(deps, 'admin', 'wrong', ip)
			).rejects.toThrow('Invalid username or password');
		}

		// Next attempt should be rate limited
		await expect(
			authenticateLogin(deps, 'admin', 'correct', ip)
		).rejects.toThrow(WorldweaverError);

		await expect(
			authenticateLogin(deps, 'admin', 'correct', ip)
		).rejects.toThrow('Too many login attempts');
	});
});
