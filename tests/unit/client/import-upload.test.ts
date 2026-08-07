import { afterEach, describe, expect, it } from 'bun:test';
import { uploadImportArchive } from '../../../src/lib/client/import-upload';

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe('uploadImportArchive', () => {
	it('sends each archive chunk as a Blob without a streaming duplex body', async () => {
		const requests: RequestInit[] = [];
		globalThis.fetch = (async (_input, init) => {
			requests.push(init ?? {});
			if (requests.length === 1) return new Response(JSON.stringify({ session: { id: 'import-1', receivedOffset: 0 }, capability: 'cap' }), { status: 201 });
			if (requests.length === 2) return new Response(JSON.stringify({ offset: 2 }));
			if (requests.length === 3) return new Response(JSON.stringify({ offset: 3 }));
			return new Response(JSON.stringify({ id: 'import-1', digest: 'digest', state: 'verifying' }));
		}) as typeof fetch;

		await uploadImportArchive(new File(['abc'], 'world.zip'), { chunkSize: 2 });

		expect(requests).toHaveLength(4);
		expect(requests[1].body).toBeInstanceOf(Blob);
		expect(requests[1].duplex).toBeUndefined();
	});
});
