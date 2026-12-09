import { WorldweaverError } from '$lib/server/core/errors';
import { readBoundedBody } from '$lib/server/adapters/runtime/bounded-body';

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 512 * 1024;

export async function fetchCatalogJson<T>(options: {
	url: string;
	headers?: Record<string, string>;
	provider: string;
	timeoutMs?: number;
}): Promise<T> {
	const signal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

	let response: Response;
	try {
		response = await fetch(options.url, {
			headers: {
				Accept: 'application/json',
				'User-Agent': 'worldweaver/0.1 (private single-host appliance)',
				...options.headers
			},
			redirect: 'error',
			signal
		});
	} catch {
		throw new WorldweaverError('CATALOG_UNAVAILABLE', `${options.provider} request failed`);
	}

	if (response.status === 429) {
		await response.body?.cancel();
		throw new WorldweaverError('CATALOG_UNAVAILABLE', `${options.provider} rate limit reached`, { rateLimited: true });
	}
	if (!response.ok) {
		await response.body?.cancel();
		throw new WorldweaverError('CATALOG_UNAVAILABLE', `${options.provider} returned HTTP ${response.status}`, {
			status: response.status
		});
	}

	const raw = await readBoundedBody(response.body, MAX_RESPONSE_BYTES, signal,
		new WorldweaverError('CATALOG_RESPONSE_INVALID', `${options.provider} response is empty, too large or timed out`));
	try {
		return JSON.parse(raw.toString('utf8')) as T;
	} catch {
		throw new WorldweaverError('CATALOG_RESPONSE_INVALID', `${options.provider} returned invalid JSON`);
	}
}
