import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fetchPublicUrl, isPublicAddress } from '../../../src/lib/server/adapters/network/public-http';
import { saveShardDataStream } from '../../../src/lib/server/use-cases/shards/files';

const DATA = '/tmp/worldweaver-test-public-http/data';
// The test server lives on loopback, so allow exactly 127.0.0.1 plus real public addresses.
const allowTestServer = (ip: string) => ip === '127.0.0.1' || isPublicAddress(ip);

let server: ReturnType<typeof Bun.serve>;
let base: string;

beforeAll(() => {
	server = Bun.serve({
		port: 0,
		hostname: '127.0.0.1',
		fetch(req) {
			const path = new URL(req.url).pathname;
			if (path === '/ok') return new Response('hello');
			if (path === '/host') return new Response(`host=${req.headers.get('host')}`);
			if (path === '/hang') return new Promise(() => {});
			if (path === '/to-ok') return Response.redirect('/ok', 302);
			if (path === '/to-metadata') return Response.redirect('http://169.254.169.254/latest/meta-data', 302);
			if (path === '/to-loopback') return Response.redirect('http://127.0.0.2:1/secret', 307);
			if (path === '/loop') return Response.redirect('/loop', 302);
			if (path === '/big') return new Response(new Uint8Array(64 * 1024));
			if (path === '/stall') {
				return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2, 3])); } }));
			}
			return new Response('nope', { status: 404 });
		}
	});
	base = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
	server.stop(true);
	rmSync('/tmp/worldweaver-test-public-http', { recursive: true, force: true });
});

beforeEach(() => {
	rmSync(DATA, { recursive: true, force: true });
	mkdirSync(DATA, { recursive: true });
});

describe('isPublicAddress', () => {
	it('rejects loopback, private, link-local, multicast, ULA and mapped addresses', () => {
		for (const ip of [
			'127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
			'100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.0.8',
			'::', '::1', 'fe80::1', 'fd00::1', 'fc00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
			'::ffff:10.0.0.1', '64:ff9b::a00:1', 'not-an-ip'
		]) expect(isPublicAddress(ip)).toBe(false);
	});

	it('accepts public addresses', () => {
		for (const ip of ['1.1.1.1', '8.8.8.8', '172.32.0.1', '192.0.43.10', '93.184.216.34', '2606:4700::1111', '::ffff:8.8.8.8', '64:ff9b::808:808']) {
			expect(isPublicAddress(ip)).toBe(true);
		}
	});
});

describe('fetchPublicUrl', () => {
	const signal = () => AbortSignal.timeout(5000);

	it('rejects loopback and private targets with the default policy', async () => {
		for (const url of [`${base}/ok`, 'http://localhost/', 'http://[::1]/', 'http://10.0.0.1/', 'http://169.254.169.254/']) {
			await expect(fetchPublicUrl(new URL(url), { signal: signal() })).rejects.toThrow(/private or local/);
		}
	});

	it('rejects a public hostname that resolves to a private address', async () => {
		await expect(fetchPublicUrl(new URL('https://evil.example/'), { signal: signal(), lookup: async () => ['93.184.216.34', '10.0.0.5'] }))
			.rejects.toThrow(/private or local/);
	});

	it('connects to the checked address even if DNS later answers with a private one (rebinding)', async () => {
		// 127.0.0.1 stands in for the public answer, 127.0.0.2 for the private one, same port.
		const internal = Bun.serve({ port: server.port, hostname: '127.0.0.2', fetch: () => new Response('internal secret') });
		try {
			const answers = [['127.0.0.1'], ['127.0.0.2']];
			const lookup = async () => answers.shift() ?? ['127.0.0.2'];
			const res = await fetchPublicUrl(new URL(`http://rebind.test:${server.port}/host`), { signal: signal(), lookup, isAllowedAddress: (ip) => ip === '127.0.0.1' });
			expect(await res.text()).toBe(`host=rebind.test:${server.port}`);
			expect(answers).toEqual([['127.0.0.2']]); // resolved once; the connection never asked DNS again
		} finally {
			internal.stop(true);
		}
	});

	it('surfaces a timeout while waiting for headers as TimeoutError', async () => {
		await expect(fetchPublicUrl(new URL(`${base}/hang`), { signal: AbortSignal.timeout(200), isAllowedAddress: allowTestServer }))
			.rejects.toMatchObject({ name: 'TimeoutError' });
	});

	it('follows redirects but checks every hop', async () => {
		const ok = await fetchPublicUrl(new URL(`${base}/to-ok`), { signal: signal(), isAllowedAddress: allowTestServer });
		expect(await ok.text()).toBe('hello');
		await expect(fetchPublicUrl(new URL(`${base}/to-metadata`), { signal: signal(), isAllowedAddress: allowTestServer })).rejects.toThrow(/private or local/);
		await expect(fetchPublicUrl(new URL(`${base}/to-loopback`), { signal: signal(), isAllowedAddress: allowTestServer })).rejects.toThrow(/private or local/);
		await expect(fetchPublicUrl(new URL(`${base}/loop`), { signal: signal(), isAllowedAddress: allowTestServer })).rejects.toThrow(/Too many redirects/);
	});
});

describe('saveShardDataStream', () => {
	it('streams a download into place', async () => {
		const res = await fetchPublicUrl(new URL(`${base}/ok`), { signal: AbortSignal.timeout(5000), isAllowedAddress: allowTestServer });
		await saveShardDataStream(DATA, 'mods/a.txt', res.body!, 1024);
		expect(readFileSync(join(DATA, 'mods/a.txt'), 'utf8')).toBe('hello');
		expect(readdirSync(join(DATA, 'mods'))).toEqual(['a.txt']);
	});

	it('rejects oversized payloads without writing anything', async () => {
		const res = await fetchPublicUrl(new URL(`${base}/big`), { signal: AbortSignal.timeout(5000), isAllowedAddress: allowTestServer });
		await expect(saveShardDataStream(DATA, 'big.bin', res.body!, 1024)).rejects.toThrow(/size limit/);
		expect(readdirSync(DATA)).toEqual([]);
	});

	it('aborts stalled streams on timeout without writing anything', async () => {
		const res = await fetchPublicUrl(new URL(`${base}/stall`), { signal: AbortSignal.timeout(300), isAllowedAddress: allowTestServer });
		await expect(saveShardDataStream(DATA, 'stall.bin', res.body!, 1024)).rejects.toMatchObject({ name: 'TimeoutError' });
		expect(readdirSync(DATA)).toEqual([]);
	});

	it('never clobbers an existing entry', async () => {
		await saveShardDataStream(DATA, 'a.txt', [new Uint8Array([1])], 10);
		await expect(saveShardDataStream(DATA, 'a.txt', [new Uint8Array([2])], 10)).rejects.toThrow(/already exists/);
		expect(readFileSync(join(DATA, 'a.txt'))[0]).toBe(1);
		expect(existsSync(join(DATA, 'a.txt'))).toBe(true);
	});
});
