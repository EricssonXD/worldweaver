import { inflateRawSync } from 'node:zlib';
import { WorldweaverError } from '$lib/server/core/errors';
import { readBoundedBody } from '$lib/server/adapters/runtime/bounded-body';
import { MODRINTH_BASE_URL } from './modrinth';
import { parseMissingModUrls } from '$lib/server/core/missing-mods';

// Packs that cannot ship third-party mods list them in the "Missing Mods Checker" config; on a headless
// server its GUI downloader fails, so the container downloads the listed URLs instead (itzg MODS).
// Real packs are 100+ MiB, so only the zip index and the one config entry are fetched (HTTP Range).
const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_DIRECTORY_BYTES = 8 * 1024 * 1024;
const TAIL_BYTES = 64 * 1024 + 22;
const MODRINTH_CDN = ['cdn.modrinth.com'];
const CONFIG_PATHS = ['overrides/config/missing_mods_checker.json', 'server-overrides/config/missing_mods_checker.json'];

/** Reads bytes [start, end] inclusive of a zip. */
type ZipReader = (start: number, end: number) => Promise<Buffer>;

/** Read one entry from a zip (stored/deflate only, no zip64); null when absent or unreadable. */
export async function readZipEntry(size: number, read: ZipReader, wanted: string[]): Promise<string | null> {
	try {
		const tailStart = Math.max(0, size - TAIL_BYTES);
		const tail = await read(tailStart, size - 1);
		let eocd = tail.length - 22;
		while (eocd >= 0 && tail.readUInt32LE(eocd) !== 0x06054b50) eocd--;
		if (eocd < 0) return null;
		const count = tail.readUInt16LE(eocd + 10), directorySize = tail.readUInt32LE(eocd + 12), directoryStart = tail.readUInt32LE(eocd + 16);
		if (directorySize > MAX_DIRECTORY_BYTES) return null;
		const directory = directoryStart >= tailStart ? tail.subarray(directoryStart - tailStart, directoryStart - tailStart + directorySize) : await read(directoryStart, directoryStart + directorySize - 1);
		let offset = 0;
		for (let i = count; i > 0; i--) {
			if (directory.readUInt32LE(offset) !== 0x02014b50) return null;
			const method = directory.readUInt16LE(offset + 10), compressed = directory.readUInt32LE(offset + 20);
			const nameLen = directory.readUInt16LE(offset + 28), next = offset + 46 + nameLen + directory.readUInt16LE(offset + 30) + directory.readUInt16LE(offset + 32);
			const local = directory.readUInt32LE(offset + 42);
			if (wanted.includes(directory.toString('utf8', offset + 46, offset + 46 + nameLen))) {
				if (compressed > MAX_CONFIG_BYTES) return null;
				const header = await read(local, local + 29);
				const start = local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
				const raw = compressed ? await read(start, start + compressed - 1) : Buffer.alloc(0);
				if (method === 0) return raw.toString('utf8');
				return method === 8 ? inflateRawSync(raw, { maxOutputLength: MAX_CONFIG_BYTES }).toString('utf8') : null;
			}
			offset = next;
		}
	} catch { /* malformed archive */ }
	return null;
}

async function fetchChecked(url: string, hosts: string[], limit: number, fetcher: typeof fetch, signal: AbortSignal, range?: [number, number]): Promise<Buffer> {
	const invalid = new WorldweaverError('CATALOG_RESPONSE_INVALID', 'Modpack download rejected');
	let current = new URL(url);
	for (let hop = 0; hop <= 2; hop++) {
		// http only for the test-mode API origin.
		if (current.protocol !== 'https:' && current.origin !== new URL(MODRINTH_BASE_URL).origin) throw invalid;
		if (!hosts.includes(current.hostname) || current.port || current.username) throw invalid;
		const response = await fetcher(current, { redirect: 'manual', signal, ...(range ? { headers: { range: `bytes=${range[0]}-${range[1]}` } } : {}) });
		if ([301, 302, 303, 307, 308].includes(response.status)) {
			await response.body?.cancel();
			const location = response.headers.get('location');
			if (!location) throw invalid;
			current = new URL(location, current);
			continue;
		}
		// A server that ignores Range answers 200 with the whole pack; refuse rather than buffer it.
		if (!response.ok || (range && response.status !== 206) || Number(response.headers.get('content-length') ?? 0) > limit) { await response.body?.cancel(); throw invalid; }
		return readBoundedBody(response.body, limit, signal, invalid);
	}
	throw invalid;
}

/** Never throws: a missing/malformed config or unreachable pack just means no extra downloads. */
export async function resolveMissingModUrls(versionId: string, fetcher: typeof fetch = fetch): Promise<string[]> {
	try {
		const signal = AbortSignal.timeout(30_000);
		const api = new URL(`${MODRINTH_BASE_URL}/version/${encodeURIComponent(versionId)}`);
		const meta = JSON.parse((await fetchChecked(api.href, [api.hostname], 8 * 1024 * 1024, fetcher, signal)).toString('utf8')) as { files?: { url?: string; primary?: boolean; filename?: string; size?: number }[] };
		const files = Array.isArray(meta.files) ? meta.files : [];
		const pack = files.find((f) => f.primary && f.filename?.endsWith('.mrpack')) ?? files.find((f) => f.filename?.endsWith('.mrpack'));
		if (!pack?.url || !Number.isSafeInteger(pack.size) || pack.size! < 22) return [];
		const config = await readZipEntry(pack.size!, (start, end) => fetchChecked(pack.url!, MODRINTH_CDN, Math.max(end - start + 1, 0), fetcher, signal, [start, end]), CONFIG_PATHS);
		return config ? parseMissingModUrls(config) : [];
	} catch { return []; }
}
