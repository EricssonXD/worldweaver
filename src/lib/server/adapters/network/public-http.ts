import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIPv4, isIPv6, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { WorldweaverError } from '$lib/server/core/errors';

const MAX_REDIRECTS = 5;

function ipv4Bytes(ip: string): number[] {
	return ip.split('.').map(Number);
}

function isPublicIPv4([a, b, c]: number[]): boolean {
	return !(
		a === 0 || a === 10 || a === 127 || a >= 224 || // this-net, RFC1918, loopback, multicast, reserved/broadcast
		(a === 100 && b >= 64 && b <= 127) || // CGNAT
		(a === 169 && b === 254) || // link-local / cloud metadata
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 192 && b === 0 && c === 0) || // IETF protocol assignments
		(a === 198 && (b === 18 || b === 19)) // benchmarking
	);
}

/** Expand an IPv6 address (incl. a dotted IPv4 tail) into 8 16-bit groups. */
function ipv6Groups(ip: string): number[] {
	let text = ip.split('%')[0].toLowerCase();
	const v4 = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
	if (v4) {
		const [a, b, c, d] = ipv4Bytes(v4[1]);
		text = text.slice(0, -v4[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}
	const [head, tail] = text.split('::');
	const headGroups = head ? head.split(':') : [];
	const tailGroups = tail === undefined ? [] : tail ? tail.split(':') : [];
	const missing = 8 - headGroups.length - tailGroups.length;
	return [...headGroups, ...Array(tail === undefined ? 0 : missing).fill('0'), ...tailGroups].map((g) => parseInt(g, 16));
}

/** True only for globally routable unicast addresses; loopback/private/link-local/multicast/ULA are rejected. */
export function isPublicAddress(ip: string): boolean {
	if (isIPv4(ip)) return isPublicIPv4(ipv4Bytes(ip));
	if (!isIPv6(ip)) return false;
	const g = ipv6Groups(ip);
	const embeddedV4 = [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff];
	if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0 || g[5] === 0xffff)) {
		// ::/96 (unspecified, loopback, IPv4-compatible) and ::ffff:0:0/96 (IPv4-mapped)
		return g[5] === 0xffff && isPublicIPv4(embeddedV4);
	}
	if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPublicIPv4(embeddedV4); // NAT64
	return !(
		(g[0] & 0xfe00) === 0xfc00 || // ULA fc00::/7
		(g[0] & 0xffc0) === 0xfe80 || // link-local fe80::/10
		(g[0] & 0xffc0) === 0xfec0 || // site-local fec0::/10
		(g[0] & 0xff00) === 0xff00 // multicast
	);
}

export interface PublicFetchOptions {
	signal: AbortSignal;
	headers?: Record<string, string>;
	lookup?: (hostname: string) => Promise<string[]>;
	/** Test seam: which resolved addresses may be contacted. */
	isAllowedAddress?: (ip: string) => boolean;
}

async function defaultLookup(hostname: string): Promise<string[]> {
	return (await dnsLookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);
}

/** Resolve and check the host; returns the address the request must connect to. */
async function assertPublicUrl(url: URL, options: PublicFetchOptions): Promise<string> {
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw new WorldweaverError('VALIDATION_FAILED', 'Only HTTP(S) URLs are allowed');
	}
	const hostname = url.hostname.replace(/^\[|\]$/g, '');
	let addresses: string[];
	try {
		addresses = await (options.lookup ?? defaultLookup)(hostname);
	} catch {
		throw new WorldweaverError('VALIDATION_FAILED', `Could not resolve host: ${hostname}`);
	}
	const allowed = options.isAllowedAddress ?? isPublicAddress;
	if (addresses.length === 0 || !addresses.every(allowed)) {
		throw new WorldweaverError('VALIDATION_FAILED', `Downloads from private or local addresses are not allowed: ${hostname}`);
	}
	return addresses[0];
}

/**
 * GET `url` over a fresh connection to `address` (the one we validated), so a second DNS
 * answer can't redirect it (DNS rebinding). Host header, SNI and certificate checks keep the hostname.
 */
function requestPinned(url: URL, address: string, options: PublicFetchOptions): Promise<Response> {
	const family = isIPv6(address) ? 6 : 4;
	const lookup: LookupFunction = (_hostname, lookupOptions, callback) => {
		if (lookupOptions.all) callback(null, [{ address, family }]);
		else callback(null, address, family);
	};
	const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
	const { signal } = options;
	return new Promise((resolve, reject) => {
		if (signal.aborted) return reject(signal.reason);
		let res: IncomingMessage | undefined;
		// Abort with the signal's reason (e.g. TimeoutError) for both the headers and the body stream, like fetch.
		// Reject here too: Bun 1.3 emits no request 'error' on destroy() when the host is an IP literal.
		const onAbort = () => { res?.destroy(signal.reason); req.destroy(signal.reason); reject(signal.reason); };
		const req = request(url, { agent: false, lookup, headers: options.headers }, (response) => {
			res = response;
			res.once('close', () => signal.removeEventListener('abort', onAbort));
			const headers = new Headers();
			for (let i = 0; i < res.rawHeaders.length; i += 2) headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
			const status = res.statusCode ?? 502;
			const nullBody = status === 204 || status === 205 || status === 304;
			if (nullBody) res.resume();
			resolve(new Response(nullBody ? null : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>), { status, statusText: res.statusMessage, headers }));
		});
		signal.addEventListener('abort', onAbort, { once: true });
		// Network/TLS failures surface as TypeError, matching fetch().
		req.on('error', (error) => reject(signal.aborted ? signal.reason : new TypeError(error.message, { cause: error })));
		req.end();
	});
}

/** GET that only talks to public addresses: every redirect hop is resolved, checked and pinned. */
export async function fetchPublicUrl(input: URL, options: PublicFetchOptions): Promise<Response> {
	let url = input;
	for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
		const address = await assertPublicUrl(url, options);
		const response = await requestPinned(url, address, options);
		const location = response.headers.get('location');
		if (response.status < 300 || response.status >= 400 || !location) return response;
		await response.body?.cancel();
		url = new URL(location, url);
	}
	throw new WorldweaverError('VALIDATION_FAILED', `Too many redirects (max ${MAX_REDIRECTS})`);
}
