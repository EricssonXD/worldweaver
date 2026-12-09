import { afterAll, describe, expect, it } from 'bun:test';
import { fetchCatalogJson } from '../../../src/lib/server/adapters/catalogs/http';

// Sends headers and the start of a body, then stalls forever.
const server = Bun.serve({
	port: 0,
	fetch: () => new Response(new ReadableStream({ start: (controller) => controller.enqueue(new TextEncoder().encode('[')) }))
});

afterAll(() => server.stop(true));

describe('fetchCatalogJson', () => {
	it('times out a response whose body stalls after the headers', async () => {
		const started = Date.now();
		await expect(fetchCatalogJson({ url: `http://localhost:${server.port}/`, provider: 'Slow', timeoutMs: 300 })).rejects.toMatchObject({
			code: 'CATALOG_UNAVAILABLE',
			message: 'Slow response failed: timed out'
		});
		expect(Date.now() - started).toBeLessThan(3000);
	});
});
