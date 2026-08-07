#!/usr/bin/env bun
import { createHash } from 'node:crypto';
import { createWriteStream, lstatSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const CHUNK_SIZE = 8 * 1024 * 1024;
const args = process.argv.slice(2);
function arg(name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
function required(name: string): string {
  const value = arg(name);
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}
function usage(): never {
  console.error('Usage: bun scripts/worldweaver-import.ts --server https://host --source /path/to/server --session SESSION_ID --archive /path/out.tar.zst --source-stopped < capability.txt');
  process.exit(2);
}
function isLocal(url: URL): boolean { return ['localhost', '127.0.0.1', '::1'].includes(url.hostname); }
function directoryHeader(): Buffer {
  const header = Buffer.alloc(512);
  header.write('data/', 0, 'ascii');
  header.write('0000755\0', 100, 'ascii');
  header.write('0000000\0', 108, 'ascii');
  header.write('0000000\0', 116, 'ascii');
  header.write('00000000000\0', 124, 'ascii');
  header.write('00000000000\0', 136, 'ascii');
  header[156] = 53;
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  header.fill(0x20, 148, 156);
  let sum = 0; for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return header;
}

async function runTar(source: string, archive: string, entries: string[]): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const tar = spawn('tar', ['--format=ustar', '-cf', '-', '-C', source, '--transform=s,^,data/,', ...entries], { stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    const zstd = spawn('zstd', ['-q', '-c'], { stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    const output = createWriteStream(archive, { mode: 0o600 });
    let error = '';
    tar.stderr.on('data', (chunk) => { error = `${error}${chunk}`.slice(-1000); });
    zstd.stderr.on('data', (chunk) => { error = `${error}${chunk}`.slice(-1000); });
    zstd.stdout.pipe(output);
    zstd.on('error', reject); tar.on('error', reject); output.on('error', reject);
    zstd.stdin.write(directoryHeader());
    tar.stdout.pipe(zstd.stdin);
    tar.stdout.on('end', () => zstd.stdin.end());
    zstd.on('close', (zstdCode) => {
      if (zstdCode === 0) resolvePromise();
      else reject(new Error(`Archive creation failed${error ? `: ${error}` : ''}`));
    });
  });
}
function sha256(bytes: Uint8Array): string { return createHash('sha256').update(bytes).digest('hex'); }
async function main(): Promise<void> {
  if (!args.includes('--source-stopped')) usage();
  const server = new URL(required('--server'));
  if (server.protocol !== 'https:' && !isLocal(server)) throw new Error('Remote imports require HTTPS');
  const source = resolve(required('--source'));
  const archiveArg = arg('--archive');
  const archive = resolve(archiveArg ?? join(process.cwd(), 'worldweaver-import.tar.zst'));
  const sessionId = required('--session');
  const sourceStat = lstatSync(source);
  if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) throw new Error('Source must be a real server directory');
  const allowed = ['world', 'world_nether', 'world_the_end', 'config', 'defaultconfigs', 'kubejs', 'ops.json', 'whitelist.json'];
  const entries = allowed.filter((entry) => {
    try { const stat = lstatSync(join(source, entry)); return !stat.isSymbolicLink() && (stat.isDirectory() || stat.isFile()); } catch { return false; }
  });
  if (!entries.includes('world')) throw new Error('Source must contain world/');
  await runTar(source, archive, entries);
  const size = statSync(archive).size;
  const token = (await new Response(Bun.stdin.stream()).text()).trim();
  if (!token) throw new Error('Capability token must be supplied on stdin');
  const statusResponse = await fetch(new URL(`/imports/${encodeURIComponent(sessionId)}/status`, server), { headers: { Authorization: `Bearer ${token}` } });
  if (!statusResponse.ok) throw new Error((await statusResponse.json() as { message?: string }).message ?? 'Could not read import session');
  let offset = (await statusResponse.json() as { session: { receivedOffset: number } }).session.receivedOffset;
  const file = Bun.file(archive);
  while (offset < size) {
    const bytes = new Uint8Array(await file.slice(offset, Math.min(offset + CHUNK_SIZE, size)).arrayBuffer());
    const response = await fetch(new URL(`/imports/${encodeURIComponent(sessionId)}/upload`, server), {
      method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Upload-Offset': String(offset), 'Upload-Checksum': `sha-256=${Buffer.from(sha256(bytes), 'hex').toString('base64')}`, 'content-type': 'application/octet-stream' }, body: bytes
    });
    if (!response.ok) throw new Error((await response.json() as { message?: string }).message ?? 'Import upload failed');
    offset = (await response.json() as { offset: number }).offset;
    console.error(`uploaded ${offset}/${size}`);
  }
  const finalized = await fetch(new URL(`/imports/${encodeURIComponent(sessionId)}/finalize`, server), { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  if (!finalized.ok) throw new Error((await finalized.json() as { message?: string }).message ?? 'Import finalization failed');
  console.log(JSON.stringify(await finalized.json()));
  if (!archiveArg) rmSync(archive, { force: true });
}
await main().catch((error) => { console.error(error instanceof Error ? error.message : 'Import failed'); process.exit(1); });
