import { randomBytes, createHash } from 'node:crypto';
import { WorldweaverError } from '$lib/server/core/errors';
import {
	SESSION_TOKEN_BYTES,
	SESSION_EXPIRY_MS,
	LOGIN_RATE_LIMIT_ATTEMPTS,
	LOGIN_RATE_LIMIT_WINDOW_MS
} from '$lib/shared/constants';

interface LoginDependencies {
	verifyPassword(password: string, hash: string): Promise<boolean>;
	hashToken(token: string): string;
	getOwnerByUsername(username: string): { id: number; password_hash: string } | null;
	createSession(idHash: string, ownerId: number, expiresAt: string): void;
}

const loginAttempts = new Map<string, { count: number; windowStart: number }>();

function rateLimitKey(username: string, ip: string): string {
	return `${username.toLowerCase()}:${ip}`;
}

function checkRateLimit(key: string): void {
	const now = Date.now();
	const entry = loginAttempts.get(key);

	if (!entry || now - entry.windowStart > LOGIN_RATE_LIMIT_WINDOW_MS) {
		loginAttempts.set(key, { count: 1, windowStart: now });
		return;
	}

	entry.count++;
	if (entry.count > LOGIN_RATE_LIMIT_ATTEMPTS) {
		throw new WorldweaverError(
			'AUTH_RATE_LIMITED',
			'Too many login attempts. Try again later.'
		);
	}
}

export function resetRateLimit(username: string, ip: string): void {
	loginAttempts.delete(rateLimitKey(username, ip));
}

export function generateSessionToken(): string {
	return randomBytes(SESSION_TOKEN_BYTES).toString('base64url');
}

export function hashSessionToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export async function authenticateLogin(
	deps: LoginDependencies,
	username: string,
	password: string,
	ipAddress: string
): Promise<{ sessionToken: string; expiresAt: string }> {
	const key = rateLimitKey(username, ipAddress);
	checkRateLimit(key);

	if (!username || !password) {
		throw new WorldweaverError('AUTH_INVALID_CREDENTIALS', 'Username and password are required');
	}

	const owner = deps.getOwnerByUsername(username);
	if (!owner) {
		throw new WorldweaverError('AUTH_INVALID_CREDENTIALS', 'Invalid username or password');
	}

	const valid = await deps.verifyPassword(password, owner.password_hash);
	if (!valid) {
		throw new WorldweaverError('AUTH_INVALID_CREDENTIALS', 'Invalid username or password');
	}

	resetRateLimit(username, ipAddress);

	const sessionToken = generateSessionToken();
	const tokenHash = deps.hashToken(sessionToken);
	const expiresAt = new Date(Date.now() + SESSION_EXPIRY_MS).toISOString();

	deps.createSession(tokenHash, owner.id, expiresAt);

	return { sessionToken, expiresAt };
}
