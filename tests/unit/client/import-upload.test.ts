import { afterEach, describe, expect, it } from 'bun:test';
import { uploadImportArchive } from '../../../src/lib/client/import-upload';

const originalFetch = globalThis.fetch;
const originalCrypto = globalThis.crypto;

afterEach(() => {
	globalThis.fetch = originalFetch;
	globalThis.crypto = originalCrypto;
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
		// Replace the whole global: Bun 1.3 does not allow redefining crypto.subtle.
		Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true, writable: true });
		const requests: RequestInit[] = [];
		fakeServer(requests);
		const result = await uploadImportArchive(new File(['abc'], 'world.zip'), { chunkSize: 2 });
		expect(result.state).toBe('verifying');
		expect(new Headers(requests[1].headers).has('upload-checksum')).toBe(false);
		expect(new Headers(requests[2].headers).get('upload-offset')).toBe('2');
	});
});

describe('uploadImportArchive recovery', () => {
	/** A tiny in-memory server: tracks the acknowledged offset like the real upload route. */
	function recoveringServer(options: { received?: number; state?: string; loseResponseAt?: number } = {}) {
		const calls: string[] = [];
		let received = options.received ?? 0;
		globalThis.fetch = (async (input, init) => {
			const url = String(input);
			const method = init?.method ?? 'GET';
			calls.push(`${method} ${url}`);
			if (method === 'POST' && url === '/imports') return new Response(JSON.stringify({ session: { id: 'new', receivedOffset: 0 } }), { status: 201 });
			if (url.endsWith('/status')) {
				if (url.includes('/gone/')) return new Response(JSON.stringify({ message: 'Import session not found' }), { status: 404 });
				return new Response(JSON.stringify({ session: { receivedOffset: received, expectedSize: 3, state: options.state ?? 'transferring' } }));
			}
			if (url.endsWith('/upload')) {
				const offset = Number(new Headers(init?.headers).get('upload-offset'));
				if (offset !== received) return new Response(JSON.stringify({ message: 'Upload chunk is invalid' }), { status: 400 });
				received += (init?.body as Blob).size;
				if (received === options.loseResponseAt) throw new TypeError('network connection lost');
				return new Response(JSON.stringify({ offset: received }));
			}
			return new Response(JSON.stringify({ id: url.split('/')[2], digest: 'digest', state: 'verifying' }), { status: 202 });
		}) as typeof fetch;
		return calls;
	}

	it('recovers from a lost response on the final chunk by reading the acknowledged offset', async () => {
		const calls = recoveringServer({ loseResponseAt: 3 });
		const result = await uploadImportArchive(new File(['abc'], 'world.zip'), { chunkSize: 2 });
		expect(result.state).toBe('verifying');
		expect(calls).toEqual(['POST /imports', 'PATCH /imports/new/upload', 'PATCH /imports/new/upload', 'GET /imports/new/status', 'POST /imports/new/finalize']);
	});

	it('resumes an earlier session from its acknowledged offset instead of creating a new one', async () => {
		const calls = recoveringServer({ received: 2, state: 'transfer_interrupted' });
		const sessions: string[] = [];
		await uploadImportArchive(new File(['abc'], 'world.zip'), { chunkSize: 2, sessionId: 'old', onSession: (id) => sessions.push(id) });
		expect(sessions).toEqual(['old']);
		expect(calls).toEqual(['GET /imports/old/status', 'PATCH /imports/old/upload', 'POST /imports/old/finalize']);
	});

	it('starts a new session when the earlier one cannot be resumed', async () => {
		const calls = recoveringServer();
		await uploadImportArchive(new File(['abc'], 'world.zip'), { chunkSize: 2, sessionId: 'gone' });
		expect(calls[0]).toBe('GET /imports/gone/status');
		expect(calls[1]).toBe('POST /imports');
		expect(calls.at(-1)).toBe('POST /imports/new/finalize');
	});
});
