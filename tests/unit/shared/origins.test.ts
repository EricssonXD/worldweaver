import { describe, expect, it } from 'bun:test';
import { configuredOrigins, parseOrigins, requestOrigin, requestProtocol, trustsForwardedHeaders, validateRequestOrigin } from '../../../src/lib/shared/origins';

describe('origin configuration', () => {
	it('accepts an exact HTTPS LAN origin', () => {
		expect(parseOrigins('https://192.168.50.7')).toEqual(['https://192.168.50.7']);
	});

	it('deduplicates exact origins and preserves ports', () => {
		expect(parseOrigins('https://192.168.50.7:8443, https://192.168.50.7:8443, https://localhost:25555')).toEqual([
			'https://192.168.50.7:8443',
			'https://localhost:25555'
		]);
	});

	it('uses ORIGIN when WORLDWEAVER_ORIGINS is unset', () => {
		expect(configuredOrigins({ ORIGIN: 'https://192.168.50.7' })).toEqual(['https://192.168.50.7']);
	});

	it('uses forwarded HTTPS for requests behind the gateway', () => {
		const request = new Request('http://worldweaver:3000/imports', {
			headers: {
				Host: 'worldweaver:3000',
				'X-Forwarded-Host': '192.168.50.7:25555',
				'X-Forwarded-Proto': 'https'
			}
		});

		for (const env of [{ COMPOSE_PROFILES: 'https' }, { COMPOSE_PROFILES: 'foo, https' }, { WORLDWEAVER_TRUST_PROXY: '1' }]) {
			expect(requestProtocol(request, new URL(request.url), env)).toBe('https');
			expect(requestOrigin(request, new URL(request.url), env)).toBe('https://192.168.50.7:25555');
		}
	});

	it('ignores forged forwarded headers on direct HTTP installs', () => {
		const request = new Request('http://lan.example:25555/imports', {
			headers: { Host: 'lan.example:25555', 'X-Forwarded-Host': 'trusted.example', 'X-Forwarded-Proto': 'https' }
		});
		for (const env of [{}, { COMPOSE_PROFILES: '' }, { WORLDWEAVER_TRUST_PROXY: '0' }]) {
			expect(trustsForwardedHeaders(env)).toBe(false);
			expect(requestProtocol(request, new URL(request.url), env)).toBe('http');
			expect(requestOrigin(request, new URL(request.url), env)).toBe('http://lan.example:25555');
		}
	});

	it('does not let a forged X-Forwarded-Host satisfy the origin check in direct mode', () => {
		const request = new Request('http://lan.example:25555/api', {
			method: 'POST',
			headers: { Host: 'lan.example:25555', Origin: 'https://evil.example', 'X-Forwarded-Host': 'evil.example', 'X-Forwarded-Proto': 'https', 'content-type': 'application/json' }
		});
		const env = { NODE_ENV: 'production', WORLDWEAVER_ORIGINS: 'http://localhost:25555' };
		expect(validateRequestOrigin(request, new URL(request.url), env)?.status).toBe(403);
		expect(validateRequestOrigin(request, new URL(request.url), { ...env, COMPOSE_PROFILES: 'https' })).toBeNull();
	});

	it('allows a same-origin request from any LAN address without an allowlist entry', () => {
		const env = { NODE_ENV: 'production', WORLDWEAVER_ORIGINS: 'http://localhost:25555' };
		for (const host of ['192.168.1.50:25555', 'myhost.lan:25555']) {
			const form = new Request(`http://${host}/login`, {
				method: 'POST',
				headers: { Host: host, Origin: `http://${host}`, 'content-type': 'application/x-www-form-urlencoded' }
			});
			expect(validateRequestOrigin(form, new URL(form.url), env)).toBeNull();
			const get = new Request(`http://${host}/`, { headers: { Host: host } });
			expect(validateRequestOrigin(get, new URL(get.url), env)).toBeNull();
		}
	});

	it('rejects cross-origin and Origin-less form mutations on a LAN address', () => {
		const env = { NODE_ENV: 'production', WORLDWEAVER_ORIGINS: 'http://localhost:25555' };
		const post = (headers: Record<string, string>) => new Request('http://192.168.1.50:25555/login', {
			method: 'POST',
			headers: { Host: '192.168.1.50:25555', 'content-type': 'application/x-www-form-urlencoded', ...headers }
		});
		for (const request of [post({ Origin: 'http://evil.example' }), post({ Origin: 'http://192.168.1.51:25555' }), post({ Origin: 'null' }), post({})]) {
			expect(validateRequestOrigin(request, new URL(request.url), env)?.status).toBe(403);
		}
	});

	it('allows a configured HTTPS request origin in production', () => {
		const request = new Request('https://192.168.50.7/imports', {
			method: 'POST',
			headers: {
				Origin: 'https://192.168.50.7',
				'content-type': 'application/json'
			}
		});

		expect(validateRequestOrigin(request, new URL(request.url), {
			NODE_ENV: 'production',
			WORLDWEAVER_ORIGINS: 'https://192.168.50.7'
		})).toBeNull();
	});

	it('rejects an origin outside the configured list', async () => {
		const request = new Request('https://192.168.50.7/imports', {
			method: 'POST',
			headers: {
				Origin: 'https://192.168.50.8',
				'content-type': 'application/json',
				Accept: 'application/json'
			}
		});

		const response = validateRequestOrigin(request, new URL(request.url), {
			NODE_ENV: 'production',
			WORLDWEAVER_ORIGINS: 'https://192.168.50.7'
		});

		expect(response?.status).toBe(403);
		const body = await response?.json();
		expect(body).toMatchObject({ code: 'ORIGIN_UNSUPPORTED' });
		expect(body.configuredOrigins).toBeUndefined();
	});
});
