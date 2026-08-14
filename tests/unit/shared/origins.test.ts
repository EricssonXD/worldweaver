import { describe, expect, it } from 'bun:test';
import { configuredOrigins, parseOrigins, requestOrigin, requestProtocol, validateRequestOrigin } from '../../../src/lib/shared/origins';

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

		expect(requestProtocol(request, new URL(request.url))).toBe('https');
		expect(requestOrigin(request, new URL(request.url))).toBe('https://192.168.50.7:25555');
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
		const request = new Request('https://192.168.50.8/imports', {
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
