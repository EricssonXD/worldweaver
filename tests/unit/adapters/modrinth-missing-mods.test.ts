import { describe, it, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { makeZip } from '../../helpers/zip';
import { parseMissingModUrls, validMissingModUrl } from '../../../src/lib/server/core/missing-mods';
import { readZipEntry, resolveMissingModUrls } from '../../../src/lib/server/adapters/catalogs/modrinth-missing-mods';

const FIXTURE = readFileSync(new URL('../../fixtures/missing_mods_checker.json', import.meta.url), 'utf8');
export const EXPECTED = [
	'https://edge.forgecdn.net/files/7296/748/ftb-library-forge-2001.2.12.jar',
	'https://edge.forgecdn.net/files/7299/157/ftb-quests-forge-2001.4.15.jar',
	'https://mediafilez.forgecdn.net/files/5000/123/BalloonBox1.20.1(Forge)vs.1.0.3.jar'
];

describe('missing mod URL validation', () => {
	it('keeps allowlisted jar URLs and drops bad hosts, dedupes', () => {
		expect(parseMissingModUrls(FIXTURE)).toEqual(EXPECTED);
		expect(parseMissingModUrls(JSON.stringify([...JSON.parse(FIXTURE), JSON.parse(FIXTURE)[0]]))).toEqual(EXPECTED);
	});
	it.each([
		'http://edge.forgecdn.net/a/b.jar', 'https://edge.forgecdn.net:8443/a/b.jar', 'https://u:p@edge.forgecdn.net/a/b.jar',
		'https://edge.forgecdn.net/a/b.zip', 'https://edge.forgecdn.net/a/b,c.jar', 'https://edge.forgecdn.net/a/b%20c.jar$', 'https://edge.forgecdn.net/a/b.jar?x=1',
		'https://edge.forgecdn.net/a b/c.jar', 'https://cdn.modrinth.com/a/b.jar'
	])('rejects %s', (url) => expect(validMissingModUrl(url)).toBe(false));
	it('repairs 8-digit file ids split as 4+4 and leaves valid paths alone', () => {
		const at = (path: string) => `https://edge.forgecdn.net/files/${path}/a.jar`;
		expect(parseMissingModUrls(JSON.stringify(['1014/4367', '1014/4067', '10144/367', '7296/748'].map((path) => ({ url: at(path) })))))
			.toEqual([at('10144/367'), at('10144/67'), at('7296/748')]);
	});
	it('is defensive about malformed input and caps entries', () => {
		expect(parseMissingModUrls('not json')).toEqual([]);
		expect(parseMissingModUrls('{"url":"x"}')).toEqual([]);
		expect(parseMissingModUrls('[null, 3, {"url": 5}]')).toEqual([]);
		const many = Array.from({ length: 100 }, (_, i) => ({ url: `https://edge.forgecdn.net/f/${i}/m${i}.jar` }));
		expect(parseMissingModUrls(JSON.stringify(many))).toHaveLength(64);
	});
});

const inMemory = (zip: Buffer) => async (start: number, end: number) => zip.subarray(start, end + 1);

describe('readZipEntry', async () => {
	it('reads the overrides or server-overrides config and ignores others', async () => {
		const zip = makeZip({ 'modrinth.index.json': '{}', 'server-overrides/config/missing_mods_checker.json': FIXTURE });
		expect(parseMissingModUrls(await readZipEntry(zip.length, inMemory(zip), ['overrides/config/missing_mods_checker.json', 'server-overrides/config/missing_mods_checker.json'])!)).toEqual(EXPECTED);
		expect(await readZipEntry(zip.length, inMemory(zip), ['nope'])).toBeNull();
		expect(await readZipEntry(7, inMemory(Buffer.from('garbage')), ['x'])).toBeNull();
	});
});

describe('resolveMissingModUrls', () => {
	const pack = makeZip({ 'overrides/config/missing_mods_checker.json': FIXTURE });
	const fakeFetch = (routes: Record<string, () => Response>) =>
		(async (input: URL | string, init?: RequestInit) => {
			const handler = routes[String(input)];
			if (!handler) return new Response('nope', { status: 404 });
			const response = handler();
			const range = new Headers(init?.headers).get('range')?.match(/^bytes=(\d+)-(\d+)$/);
			if (!range || response.status !== 200) return response;
			return new Response(Buffer.from(await response.arrayBuffer()).subarray(Number(range[1]), Number(range[2]) + 1), { status: 206 });
		}) as unknown as typeof fetch;
	const meta = (url: string, size = pack.length) => () => Response.json({ files: [{ url, filename: 'x.mrpack', primary: true, size }] });

	it('downloads the primary mrpack from the Modrinth CDN and returns URLs', async () => {
		const urls = await resolveMissingModUrls('v1', fakeFetch({
			'https://api.modrinth.com/v2/version/v1': meta('https://cdn.modrinth.com/data/p/versions/v1/x.mrpack'),
			'https://cdn.modrinth.com/data/p/versions/v1/x.mrpack': () => new Response(pack)
		}));
		expect(urls).toEqual(EXPECTED);
	});
	it('returns [] for a foreign host, oversized/absent file, or network failure', async () => {
		expect(await resolveMissingModUrls('v1', fakeFetch({ 'https://api.modrinth.com/v2/version/v1': meta('https://evil.example.com/x.mrpack') }))).toEqual([]);
		expect(await resolveMissingModUrls('v1', fakeFetch({}))).toEqual([]);
		expect(await resolveMissingModUrls('v1', (async () => { throw new Error('down'); }) as unknown as typeof fetch)).toEqual([]);
		const noConfig = makeZip({ 'modrinth.index.json': '{}' });
		expect(await resolveMissingModUrls('v1', fakeFetch({
			'https://api.modrinth.com/v2/version/v1': meta('https://cdn.modrinth.com/x.mrpack', noConfig.length),
			'https://cdn.modrinth.com/x.mrpack': () => new Response(noConfig)
		}))).toEqual([]);
	});
	it('returns [] when the CDN ignores Range instead of buffering the whole pack', async () => {
		const ignoring = (async (input: URL | string) => String(input).includes('api.') ? meta('https://cdn.modrinth.com/x.mrpack')() : new Response(pack)) as unknown as typeof fetch;
		expect(await resolveMissingModUrls('v1', ignoring)).toEqual([]);
	});
	it('refuses a redirect off the CDN', async () => {
		const urls = await resolveMissingModUrls('v1', fakeFetch({
			'https://api.modrinth.com/v2/version/v1': meta('https://cdn.modrinth.com/x.mrpack'),
			'https://cdn.modrinth.com/x.mrpack': () => new Response(null, { status: 302, headers: { location: 'https://evil.example.com/x.mrpack' } })
		}));
		expect(urls).toEqual([]);
	});
});
