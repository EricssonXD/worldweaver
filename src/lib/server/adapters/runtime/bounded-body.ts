import { WorldweaverError } from '$lib/server/core/errors';

export async function readBoundedBody(body: ReadableStream<Uint8Array> | null, limit: number, signal: AbortSignal, error: WorldweaverError): Promise<Buffer<ArrayBuffer>> {
	if (!body) throw error;
	const reader = body.getReader();
	const cancel = () => { void reader.cancel().catch(() => {}); };
	if (signal.aborted) cancel();
	signal.addEventListener('abort', cancel, { once: true });
	try {
		const chunks: Uint8Array[] = [];
		let size = 0;
		for (;;) {
			const { value, done } = await reader.read();
			if (signal.aborted) throw error;
			if (done) return Buffer.concat(chunks, size);
			size += value.length;
			if (size > limit) throw error;
			chunks.push(value);
		}
	} catch {
		cancel();
		throw error;
	} finally {
		signal.removeEventListener('abort', cancel);
		reader.releaseLock();
	}
}
