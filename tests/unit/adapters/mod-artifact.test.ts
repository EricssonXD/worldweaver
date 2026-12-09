import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import type { ModArtifact } from '../../../src/lib/server/contracts/mod-catalog';
import { downloadModArtifact, isDownloadableMod } from '../../../src/lib/server/adapters/catalogs/mod-artifact';

const artifact: ModArtifact = {
	id: 'A', label: 'A', filename: 'extra.jar', url: 'https://cdn.modrinth.com/extra.jar', size: 3,
	algorithm: 'sha512', hash: createHash('sha512').update('jar').digest('hex')
};
const mock = (callback: (url: URL, init: RequestInit) => Response) => (async (url: URL, init: RequestInit) => callback(url, init)) as typeof fetch;

describe('mod artifact download', () => {
	it('verifies exact size, digest and a same-provider redirect without forwarding credentials', async () => {
		let calls = 0;
		const fetcher = mock((url, init) => {
			calls++;
			expect(init.redirect).toBe('manual');
			expect(init.headers).toBeUndefined();
			return url.pathname === '/extra.jar' ? new Response(null, { status: 307, headers: { location: '/second.jar' } }) : new Response('jar');
		});
		expect((await downloadModArtifact(artifact, 'modrinth', fetcher)).toString()).toBe('jar');
		expect(calls).toBe(2);
	});

	it('never follows an off-provider redirect or downloads an invalid initial URL', async () => {
		let calls = 0;
		const fetcher = mock(() => { calls++; return new Response(null, { status: 302, headers: { location: 'http://localhost/anything' } }); });
		await expect(downloadModArtifact(artifact, 'modrinth', fetcher)).rejects.toMatchObject({ code: 'CATALOG_RESPONSE_INVALID' });
		await expect(downloadModArtifact({ ...artifact, url: 'https://cdn.modrinth.com.evil.invalid/extra.jar' }, 'modrinth', fetcher)).rejects.toMatchObject({ code: 'CATALOG_RESPONSE_INVALID' });
		expect(isDownloadableMod({ ...artifact, url: 'https://edge.forgecdn.net/extra.jar' }, 'curseforge')).toBe(true);
		expect(calls).toBe(1);
	});

	it('rejects streamed overrun, truncation, wrong hashes, and excess advertised size', async () => {
		for (const body of ['jar!', 'ja', 'bad']) {
			await expect(downloadModArtifact(artifact, 'modrinth', mock(() => new Response(body)))).rejects.toMatchObject({ code: 'CATALOG_RESPONSE_INVALID' });
		}
		expect(isDownloadableMod({ ...artifact, size: 16 * 1024 * 1024 }, 'modrinth')).toBe(false);
	});
});
