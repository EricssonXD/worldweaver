import { WorldweaverError } from '$lib/server/core/errors';

const DEFAULT_TIMEOUT_MS = 15_000;
/** Popular Modrinth projects list thousands of versions; 512 KiB rejected them. */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export async function fetchCatalogJson<T>(options: {
	url: string;
	headers?: Record<string, string>;
	provider: string;
	timeoutMs?: number;
}): Promise<T> {
	const controller = new AbortController();
	// Cleared only after the body is read: a server that sends headers and then stalls still times out.
	const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	const chunks: Uint8Array[] = [];
	try {
		let response: Response;
		try {
			response = await fetch(options.url, {
				headers: {
					Accept: 'application/json',
					'User-Agent': 'worldweaver/0.1 (private single-host appliance)',
					...options.headers
				},
				redirect: 'error',
				signal: controller.signal
			});
		} catch (error) {
			throw new WorldweaverError(
				'CATALOG_UNAVAILABLE',
				`${options.provider} request failed: ${error instanceof Error ? error.message : String(error)}`
			);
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
		} catch (error) {
			if (error instanceof WorldweaverError) throw error;
			throw new WorldweaverError(
				'CATALOG_UNAVAILABLE',
				`${options.provider} response failed: ${controller.signal.aborted ? 'timed out' : error instanceof Error ? error.message : String(error)}`
			);
		} finally {
			reader.releaseLock();
		}
	} finally {
		clearTimeout(timer);
	}

	try {
		return JSON.parse(new TextDecoder().decode(Buffer.concat(chunks))) as T;
	} catch {
		throw new WorldweaverError('CATALOG_RESPONSE_INVALID', `${options.provider} returned invalid JSON`);
	}
}
