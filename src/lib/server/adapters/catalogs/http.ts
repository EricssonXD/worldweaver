import { WorldweaverError } from '$lib/server/core/errors';

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 512 * 1024;

export async function fetchCatalogJson<T>(options: {
	url: string;
	headers?: Record<string, string>;
	provider: string;
	timeoutMs?: number;
}): Promise<T> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

	let response: Response;
	try {
		response = await fetch(options.url, {
			headers: {
				Accept: 'application/json',
				'User-Agent': 'worldweaver/0.1 (private single-host appliance)',
				...options.headers
			},
			signal: controller.signal
		});
	} catch (error) {
		throw new WorldweaverError(
			'CATALOG_UNAVAILABLE',
			`${options.provider} request failed: ${error instanceof Error ? error.message : String(error)}`
		);
	} finally {
		clearTimeout(timer);
	}

	if (response.status === 429) {
		throw new WorldweaverError('CATALOG_UNAVAILABLE', `${options.provider} rate limit reached`, { rateLimited: true });
	}
	if (!response.ok) {
		throw new WorldweaverError('CATALOG_UNAVAILABLE', `${options.provider} returned HTTP ${response.status}`, {
			status: response.status
		});
	}

	const reader = response.body?.getReader();
	if (!reader) throw new WorldweaverError('CATALOG_RESPONSE_INVALID', `${options.provider} returned an empty body`);

	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > MAX_RESPONSE_BYTES) {
				throw new WorldweaverError('CATALOG_RESPONSE_INVALID', `${options.provider} response is too large`);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}

	try {
		return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as T;
	} catch {
		throw new WorldweaverError('CATALOG_RESPONSE_INVALID', `${options.provider} returned invalid JSON`);
	}
}
