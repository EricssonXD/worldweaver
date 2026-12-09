import { createHash } from 'node:crypto';
import { WorldweaverError } from '$lib/server/core/errors';
import { isModFilename, MAX_EXTRA_MOD_BYTES, type ModPlatform } from '$lib/server/core/extra-mods';
import type { ModArtifact } from '$lib/server/contracts/mod-catalog';
import { readBoundedBody } from '$lib/server/adapters/runtime/bounded-body';

const CDNS = { modrinth: ['cdn.modrinth.com'], curseforge: ['edge.forgecdn.net', 'mediafilez.forgecdn.net', 'media.forgecdn.net'] };

function checkedUrl(value: string, platform: ModPlatform): URL | null {
	try {
		const url = new URL(value);
		return url.protocol === 'https:' && !url.port && !url.username && !url.password && CDNS[platform].includes(url.hostname) ? url : null;
	} catch { return null; }
}

export function isDownloadableMod(artifact: ModArtifact, platform: ModPlatform): boolean {
	return isModFilename(artifact.filename) && Number.isSafeInteger(artifact.size) && artifact.size > 0 && artifact.size <= MAX_EXTRA_MOD_BYTES &&
		/^[a-f0-9]+$/i.test(artifact.hash) && artifact.hash.length === (artifact.algorithm === 'sha512' ? 128 : 40) && !!checkedUrl(artifact.url, platform);
}

export async function downloadModArtifact(artifact: ModArtifact, platform: ModPlatform, fetcher = fetch): Promise<Buffer> {
	const invalid = new WorldweaverError('CATALOG_RESPONSE_INVALID', 'The provider artifact could not be verified');
	if (!isDownloadableMod(artifact, platform)) throw invalid;
	const signal = AbortSignal.timeout(25_000);
	let url = checkedUrl(artifact.url, platform)!;
	for (let hop = 0; hop <= 2; hop++) {
		let response: Response;
		try { response = await fetcher(url, { redirect: 'manual', signal }); }
		catch { throw new WorldweaverError('CATALOG_UNAVAILABLE', 'Could not download the provider artifact'); }
		if ([301, 302, 303, 307, 308].includes(response.status)) {
			await response.body?.cancel();
			const location = response.headers.get('location');
			let redirect: URL | null = null;
			try { if (location) redirect = checkedUrl(new URL(location, url).href, platform); } catch { /* Refuse invalid URLs */ }
			if (!redirect) throw invalid;
			url = redirect;
			continue;
		}
		const length = response.headers.get('content-length');
		if (!response.ok || (length !== null && Number(length) > artifact.size)) {
			await response.body?.cancel();
			throw invalid;
		}
		const bytes = await readBoundedBody(response.body, artifact.size, signal, invalid);
		if (bytes.length !== artifact.size || createHash(artifact.algorithm).update(bytes).digest('hex') !== artifact.hash.toLowerCase()) throw invalid;
		return bytes;
	}
	throw invalid;
}
