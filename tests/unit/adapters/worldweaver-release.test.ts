import { describe, expect, it } from 'bun:test';
import { checkWorldweaverRelease } from '../../../src/lib/server/adapters/runtime/worldweaver-release';

describe('release check', () => {
	it('advertises only a newer release whose image is latest', async () => {
		const fetcher = async (input: string | URL | Request) => {
			const url = String(input);
			if (url.includes('api.github.com')) return Response.json({ tag_name: 'v1.10.0' });
			if (url.includes('/token?')) return Response.json({ token: 'test' });
			return new Response(null, { headers: { 'docker-content-digest': 'sha256:abc' } });
		};
		expect(await checkWorldweaverRelease('v1.9.0', fetcher as typeof fetch)).toEqual({ latest: 'v1.10.0', available: true, error: false });
		expect((await checkWorldweaverRelease('v2.0.0', fetcher as typeof fetch)).available).toBe(false);
	});
	it('handles unknown versions and network failures without claiming an update', async () => {
		expect((await checkWorldweaverRelease('unknown')).error).toBe(true);
		expect((await checkWorldweaverRelease('v1.0.0', (() => Promise.reject(new Error('offline'))) as typeof fetch)).error).toBe(true);
	});
	it('does not advertise a release before latest points to its image', async () => {
		const fetcher = async (input: string | URL | Request) => {
			const url = String(input);
			if (url.includes('api.github.com')) return Response.json({ tag_name: 'v2.0.0' });
			if (url.includes('/token?')) return Response.json({ token: 'test' });
			return new Response(null, { headers: { 'docker-content-digest': url.endsWith('latest') ? 'old' : 'new' } });
		};
		expect((await checkWorldweaverRelease('v1.0.0', fetcher as typeof fetch)).available).toBe(false);
	});
});
