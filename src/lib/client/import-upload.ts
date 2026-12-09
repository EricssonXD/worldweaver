export interface ImportUploadResult {
	id: string;
	digest: string;
	state: string;
}

export interface ImportUploadOptions {
	endpoint?: string;
	chunkSize?: number;
	signal?: AbortSignal;
	onProgress?: (offset: number, total: number) => void;
	/** Resume this earlier session for the same file instead of creating (and reserving) a new one. */
	sessionId?: string;
	/** Reports the session id as soon as it exists, so a failed upload can be resumed. */
	onSession?: (id: string) => void;
}

const MAX_CHUNK_ATTEMPTS = 3;
const RESUMABLE_STATES = ['queued', 'transferring', 'paused', 'transfer_interrupted', 'verifying'];

function base64(bytes: ArrayBuffer): string {
	let value = '';
	for (const byte of new Uint8Array(bytes)) value += String.fromCharCode(byte);
	return btoa(value);
}

async function errorMessage(response: Response, fallback: string): Promise<string> {
	try { return ((await response.json()) as { message?: string }).message ?? fallback; } catch { return fallback; }
}

/**
 * Upload a prebuilt archive in bounded File.slice chunks; no whole-file buffer or secret persistence.
 * Browser mode authenticates with the same-origin session cookie: the Bearer capability is for the
 * remote CLI and is refused over plain HTTP on LAN addresses.
 */
export async function uploadImportArchive(file: File, options: ImportUploadOptions = {}): Promise<ImportUploadResult> {
	const endpoint = options.endpoint ?? '/imports';
	const chunkSize = options.chunkSize ?? 8 * 1024 * 1024;
	if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > 8 * 1024 * 1024) throw new Error('Invalid import chunk size');
	const sessionUrl = (id: string) => `${endpoint}/${encodeURIComponent(id)}`;
	/** The server's acknowledged session, or null when it cannot be resumed. */
	const status = async (id: string) => {
		const response = await fetch(`${sessionUrl(id)}/status`, { signal: options.signal });
		if (!response.ok) return null;
		const { session } = await response.json() as { session: { receivedOffset: number; expectedSize: number | null; state: string } };
		return session.expectedSize === file.size && RESUMABLE_STATES.includes(session.state) ? session : null;
	};

	let id = options.sessionId;
	let offset = id ? (await status(id))?.receivedOffset : undefined;
	if (id === undefined || offset === undefined) {
		const createdResponse = await fetch(endpoint, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ sourceMode: 'browser_upload', expectedSize: file.size, sourceStopped: true }),
			signal: options.signal
		});
		if (!createdResponse.ok) throw new Error(await errorMessage(createdResponse, 'Could not create import session'));
		const created = await createdResponse.json() as { session: { id: string; receivedOffset: number } };
		id = created.session.id;
		offset = created.session.receivedOffset;
	}
	options.onSession?.(id);
	// crypto.subtle is absent on plain-HTTP non-localhost pages; finalize still verifies the whole-archive digest.
	const subtle = globalThis.crypto?.subtle;
	let failures = 0;
	while (offset < file.size) {
		const chunk = file.slice(offset, Math.min(offset + chunkSize, file.size));
		const headers: Record<string, string> = { 'Upload-Offset': String(offset), 'content-type': 'application/octet-stream' };
		if (subtle) headers['Upload-Checksum'] = `sha-256=${base64(await subtle.digest('SHA-256', await chunk.arrayBuffer()))}`;
		let response: Response | undefined;
		try {
			// Blob bodies are handled by fetch without the streaming-body duplex requirement.
			response = await fetch(`${sessionUrl(id)}/upload`, { method: 'PATCH', headers, body: chunk, signal: options.signal });
		} catch (error) {
			if (options.signal?.aborted) throw error;
		}
		if (response?.ok) {
			offset = (await response.json() as { offset: number }).offset;
			failures = 0;
		} else {
			// Lost response or rejected chunk: continue from whatever the server acknowledged.
			const message = response ? await errorMessage(response, 'Import upload failed') : 'Import upload failed';
			const acknowledged = ++failures < MAX_CHUNK_ATTEMPTS ? await status(id) : null;
			if (!acknowledged) throw new Error(message);
			offset = acknowledged.receivedOffset;
		}
		options.onProgress?.(offset, file.size);
	}
	const finalized = await fetch(`${sessionUrl(id)}/finalize`, { method: 'POST', signal: options.signal });
	if (!finalized.ok) throw new Error(await errorMessage(finalized, 'Import finalization failed'));
	return await finalized.json() as ImportUploadResult;
}
