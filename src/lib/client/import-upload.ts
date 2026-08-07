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
}

function base64(bytes: ArrayBuffer): string {
  let value = '';
  for (const byte of new Uint8Array(bytes)) value += String.fromCharCode(byte);
  return btoa(value);
}

/** Upload a prebuilt archive in bounded File.slice chunks; no whole-file buffer or secret persistence. */
export async function uploadImportArchive(file: File, options: ImportUploadOptions = {}): Promise<ImportUploadResult> {
  const endpoint = options.endpoint ?? '/imports';
  const chunkSize = options.chunkSize ?? 8 * 1024 * 1024;
  if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > 8 * 1024 * 1024) throw new Error('Invalid import chunk size');
  const createdResponse = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sourceMode: 'browser_upload', expectedSize: file.size, sourceStopped: true }),
    signal: options.signal
  });
  if (!createdResponse.ok) throw new Error((await createdResponse.json()).message ?? 'Could not create import session');
  const created = await createdResponse.json() as { session: { id: string; receivedOffset: number }; capability: string };
  let offset = created.session.receivedOffset;
  while (offset < file.size) {
    const chunk = file.slice(offset, Math.min(offset + chunkSize, file.size));
    const digest = await crypto.subtle.digest('SHA-256', await chunk.arrayBuffer());
    const response = await fetch(`${endpoint}/${encodeURIComponent(created.session.id)}/upload`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${created.capability}`,
        'Upload-Offset': String(offset),
        'Upload-Checksum': `sha-256=${base64(digest)}`,
        'content-type': 'application/octet-stream'
      },
      body: chunk.stream(),
      signal: options.signal
    });
    if (!response.ok) throw new Error((await response.json()).message ?? 'Import upload failed');
    offset = (await response.json() as { offset: number }).offset;
    options.onProgress?.(offset, file.size);
  }
  const finalized = await fetch(`${endpoint}/${encodeURIComponent(created.session.id)}/finalize`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${created.capability}` },
    signal: options.signal
  });
  if (!finalized.ok) throw new Error((await finalized.json()).message ?? 'Import finalization failed');
  return await finalized.json() as ImportUploadResult;
}
