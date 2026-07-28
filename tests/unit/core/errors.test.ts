import { describe, it, expect } from 'bun:test';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

describe('WorldweaverError', () => {
	it('creates an error with code and message', () => {
		const err = new WorldweaverError('VALIDATION_FAILED', 'Invalid slug');
		expect(err.code).toBe('VALIDATION_FAILED');
		expect(err.message).toBe('Invalid slug');
		expect(err.name).toBe('WorldweaverError');
	});

	it('carries safe details', () => {
		const err = new WorldweaverError('SHARD_NOT_FOUND', 'Shard not found', { shardId: 'abc' });
		expect(err.safeDetails).toEqual({ shardId: 'abc' });
	});

	it('toSafe() returns code, message, and details when present', () => {
		const err = new WorldweaverError('PORT_UNAVAILABLE', 'Port taken', { port: 25565 });
		const safe = err.toSafe();
		expect(safe).toEqual({
			code: 'PORT_UNAVAILABLE',
			message: 'Port taken',
			details: { port: 25565 }
		});
	});

	it('toSafe() omits details when empty', () => {
		const err = new WorldweaverError('AUTH_REQUIRED', 'Login required');
		const safe = err.toSafe();
		expect(safe.code).toBe('AUTH_REQUIRED');
		expect(safe.details).toBeUndefined();
	});

	it('does not leak stack in toSafe()', () => {
		const err = new WorldweaverError('INTERNAL_ERROR', 'oops');
		const safe = err.toSafe();
		expect((safe as any).stack).toBeUndefined();
	});
});
