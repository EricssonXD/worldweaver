import { afterEach, describe, expect, it } from 'bun:test';
import { uploadImportArchive } from '../../../src/lib/client/import-upload';

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
	delete (globalThis.crypto as { subtle?: unknown }).subtle;
});

function fakeServer(requests: RequestInit[]) {
	globalThis.fetch = (async (_input, init) => {
		requests.push(init ?? {});
		if (requests.length === 1) return new Response(JSON.stringify({ session: { id: 'import-1', receivedOffset: 0 }, capability: 'cap' }), { status: 201 });
		if (requests.length === 2) return new Response(JSON.stringify({ offset: 2 }));
		if (requests.length === 3) return new Response(JSON.stringify({ offset: 3 }));
		return new Response(JSON.stringify({ id: 'import-1', digest: 'digest', state: 'verifying' }));
	}) as typeof fetch;
}

describe('uploadImportArchive', () => {
	it('sends each archive chunk as a Blob without a streaming duplex body', async () => {
		const requests: RequestInit[] = [];
		fakeServer(requests);

		await uploadImportArchive(new File(['abc'], 'world.zip'), { chunkSize: 2 });

		expect(requests).toHaveLength(4);
		expect(requests[1].body).toBeInstanceOf(Blob);
		expect(requests[1].duplex).toBeUndefined();
		expect((requests[1].headers as Record<string, string>)['Upload-Checksum']).toMatch(/^sha-256=/);
	});

	it('uses the session cookie, never a Bearer capability', async () => {
		const requests: RequestInit[] = [];
		fakeServer(requests);
		await uploadImportArchive(new File(['abc'], 'world.zip'), { chunkSize: 2 });
		for (const request of requests) expect(new Headers(request.headers).has('authorization')).toBe(false);
	});

	it('omits the chunk checksum when crypto.subtle is unavailable (plain-HTTP LAN page)', async () => {
		Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true });
		const requests: RequestInit[] = [];
		fakeServer(requests);
		const result = await uploadImportArchive(new File(['abc'], 'world.zip'), { chunkSize: 2 });
		expect(result.state).toBe('verifying');
		expect(new Headers(requests[1].headers).has('upload-checksum')).toBe(false);
		expect(new Headers(requests[2].headers).get('upload-offset')).toBe('2');
	});
});
