import { describe, it, expect } from 'bun:test';
import {
	assertValidTransition,
	ALLOWED_TRANSITIONS,
	isTerminal,
	isActive,
} from '../../../src/lib/server/adapters/persistence/operation-state';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

describe('assertValidTransition', () => {
	it('allows queued → running', () => {
		expect(() => assertValidTransition('queued', 'running')).not.toThrow();
	});

	it('allows running → succeeded', () => {
		expect(() => assertValidTransition('running', 'succeeded')).not.toThrow();
	});

	it('allows running → failed', () => {
		expect(() => assertValidTransition('running', 'failed')).not.toThrow();
	});

	it('allows running → interrupted', () => {
		expect(() => assertValidTransition('running', 'interrupted')).not.toThrow();
	});

	it('rejects queued → succeeded (skips running)', () => {
		expect(() => assertValidTransition('queued', 'succeeded')).toThrow(WorldweaverError);
	});

	it('rejects queued → interrupted', () => {
		expect(() => assertValidTransition('queued', 'interrupted')).toThrow(WorldweaverError);
	});

	it('rejects succeeded → running (no reverse)', () => {
		expect(() => assertValidTransition('succeeded', 'running')).toThrow(WorldweaverError);
	});

	it('rejects failed → running (no reverse)', () => {
		expect(() => assertValidTransition('failed', 'running')).toThrow(WorldweaverError);
	});

	it('rejects interrupted → running (terminal)', () => {
		expect(() => assertValidTransition('interrupted', 'running')).toThrow(WorldweaverError);
	});

	it('rejects unknown status', () => {
		expect(() => assertValidTransition('queued', 'unknown')).toThrow(WorldweaverError);
	});

	it('provides the error code SHARD_STATE_CONFLICT', () => {
		try {
			assertValidTransition('failed', 'succeeded');
			expect.unreachable();
		} catch (err) {
			expect(err).toBeInstanceOf(WorldweaverError);
			if (err instanceof WorldweaverError) {
				expect(err.code).toBe('SHARD_STATE_CONFLICT');
			}
		}
	});
});

describe('isTerminal', () => {
	it('succeeded is terminal', () => expect(isTerminal('succeeded')).toBe(true));
	it('failed is terminal', () => expect(isTerminal('failed')).toBe(true));
	it('interrupted is terminal', () => expect(isTerminal('interrupted')).toBe(true));
	it('queued is not terminal', () => expect(isTerminal('queued')).toBe(false));
	it('running is not terminal', () => expect(isTerminal('running')).toBe(false));
});

describe('isActive', () => {
	it('queued is active', () => expect(isActive('queued')).toBe(true));
	it('running is active', () => expect(isActive('running')).toBe(true));
	it('succeeded is not active', () => expect(isActive('succeeded')).toBe(false));
	it('failed is not active', () => expect(isActive('failed')).toBe(false));
	it('interrupted is not active', () => expect(isActive('interrupted')).toBe(false));
});

describe('ALLOWED_TRANSITIONS', () => {
	it('defines a map for every status', () => {
		const statuses: Array<string> = ['queued', 'running', 'succeeded', 'failed', 'interrupted'];
		for (const s of statuses) {
			expect(ALLOWED_TRANSITIONS.has(s)).toBe(true);
		}
	});

	it('queued can only go to running', () => {
		const allowed = ALLOWED_TRANSITIONS.get('queued')!;
		expect(allowed).toEqual(new Set(['running']));
	});

	it('running can go to succeeded, failed, interrupted', () => {
		const allowed = ALLOWED_TRANSITIONS.get('running')!;
		expect(allowed.has('succeeded')).toBe(true);
		expect(allowed.has('failed')).toBe(true);
		expect(allowed.has('interrupted')).toBe(true);
	});

	it('terminal states have no transitions', () => {
		expect(ALLOWED_TRANSITIONS.get('succeeded')!.size).toBe(0);
		expect(ALLOWED_TRANSITIONS.get('failed')!.size).toBe(0);
		expect(ALLOWED_TRANSITIONS.get('interrupted')!.size).toBe(0);
	});
});
