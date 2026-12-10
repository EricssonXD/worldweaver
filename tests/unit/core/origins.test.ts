import { describe, expect, it } from 'bun:test';
import { configuredOrigins, parseOrigins, validateRequestOrigin } from '../../../src/lib/shared/origins';

describe('origin configuration', () => {
	it('parses and deduplicates comma-separated origins', () => {
		expect(parseOrigins('https://one.example/, https://two.example, https://one.example')).toEqual([
			'https://one.example',
			'https://two.example'
		]);
	});

	it('rejects origins with paths or unsupported protocols', () => {
		expect(() => parseOrigins('https://example.com/admin')).toThrow();
		expect(() => parseOrigins('ftp://example.com')).toThrow();
	});

	it('falls back to ORIGIN when the list is unset', () => {
		expect(configuredOrigins({ ORIGIN: 'http://localhost:25555' })).toEqual(['http://localhost:25555']);
	});

	it('returns a clear error for an unsupported production origin', async () => {
		const response = validateRequestOrigin(
			new Request('https://right.example/settings', { headers: { host: 'right.example', origin: 'https://wrong.example' } }),
			new URL('https://right.example/settings'),
			{ NODE_ENV: 'production', WORLDWEAVER_ORIGINS: 'https://right.example' }
		);

		expect(response?.status).toBe(403);
		expect(response?.headers.get('content-type')).toContain('text/plain');
		expect(await response?.text()).toContain('WORLDWEAVER_ORIGINS');
	});

	it('allows configured origins and rejects cross-site form mutations', () => {
		const allowed = validateRequestOrigin(
			new Request('https://right.example/settings', {
				method: 'POST',
				headers: { host: 'right.example', origin: 'https://right.example', 'content-type': 'application/x-www-form-urlencoded' }
			}),
			new URL('https://right.example/settings'),
			{ NODE_ENV: 'production', WORLDWEAVER_ORIGINS: 'https://right.example' }
		);
		const rejected = validateRequestOrigin(
			new Request('https://right.example/settings', {
				method: 'POST',
				headers: { host: 'right.example', origin: 'https://wrong.example', 'content-type': 'application/x-www-form-urlencoded' }
			}),
			new URL('https://right.example/settings'),
			{ NODE_ENV: 'production', WORLDWEAVER_ORIGINS: 'https://right.example' }
		);

		expect(allowed).toBeNull();
		expect(rejected?.status).toBe(403);
	});
});
