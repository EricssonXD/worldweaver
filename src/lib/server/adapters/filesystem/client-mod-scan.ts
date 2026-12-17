import { closeSync, fstatSync, openSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isSafeExcludedJar } from '$lib/server/core/client-mod-crash';
import { inflateRawSync } from 'node:zlib';

// Ranking hint only: share of a jar's classes whose bytecode names client-only packages.
const CLIENT_REFS = [Buffer.from('net/minecraft/client/'), Buffer.from('com/mojang/blaze3d/'), Buffer.from('realmsclient')];
const MAX_JAR_BYTES = 64 * 1024 * 1024;
const MAX_CLASSES = 5000;
const MAX_CLASS_BYTES = 2 * 1024 * 1024;

/** 0..1 client-reference ratio of the jar's classes; 0 when unreadable, oversized or malformed. */
export function clientReferenceRatio(jarPath: string): number {
	try {
		const fd = openSync(jarPath, 'r');
		let zip: Buffer;
		try {
			if (fstatSync(fd).size > MAX_JAR_BYTES) return 0;
			zip = readFileSync(fd);
		} finally { closeSync(fd); }
		let eocd = zip.length - 22;
		while (eocd >= 0 && zip.readUInt32LE(eocd) !== 0x06054b50) eocd--;
		if (eocd < 0) return 0;
		let offset = zip.readUInt32LE(eocd + 16);
		let total = 0, hits = 0;
		for (let i = zip.readUInt16LE(eocd + 10); i > 0 && total < MAX_CLASSES; i--) {
			if (zip.readUInt32LE(offset) !== 0x02014b50) break;
			const method = zip.readUInt16LE(offset + 10), compressed = zip.readUInt32LE(offset + 20), local = zip.readUInt32LE(offset + 42);
			const nameLen = zip.readUInt16LE(offset + 28);
			const name = zip.toString('utf8', offset + 46, offset + 46 + nameLen);
			offset += 46 + nameLen + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
			if (!name.endsWith('.class') || compressed > MAX_CLASS_BYTES) continue;
			const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
			const raw = zip.subarray(start, start + compressed);
			const bytes = method === 0 ? raw : method === 8 ? inflateRawSync(raw, { maxOutputLength: MAX_CLASS_BYTES }) : null;
			if (!bytes) continue;
			total++;
			if (CLIENT_REFS.some((ref) => bytes.includes(ref))) hits++;
		}
		return total ? hits / total : 0;
	} catch { return 0; }
}

const METADATA_ENTRIES = ['META-INF/mods.toml', 'META-INF/neoforge.mods.toml', 'fabric.mod.json'];
const MAX_METADATA_BYTES = 1024 * 1024;

/** Read the first present entry of `wanted` from a zip as text; null when absent or unreadable. */
function readJarText(jarPath: string, wanted: string[]): { name: string; text: string }[] {
	const found: { name: string; text: string }[] = [];
	try {
		const fd = openSync(jarPath, 'r');
		let zip: Buffer;
		try {
			if (fstatSync(fd).size > MAX_JAR_BYTES) return found;
			zip = readFileSync(fd);
		} finally { closeSync(fd); }
		let eocd = zip.length - 22;
		while (eocd >= 0 && zip.readUInt32LE(eocd) !== 0x06054b50) eocd--;
		if (eocd < 0) return found;
		let offset = zip.readUInt32LE(eocd + 16);
		for (let i = zip.readUInt16LE(eocd + 10); i > 0; i--) {
			if (zip.readUInt32LE(offset) !== 0x02014b50) break;
			const method = zip.readUInt16LE(offset + 10), compressed = zip.readUInt32LE(offset + 20), local = zip.readUInt32LE(offset + 42);
			const nameLen = zip.readUInt16LE(offset + 28);
			const name = zip.toString('utf8', offset + 46, offset + 46 + nameLen);
			offset += 46 + nameLen + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32);
			if (!wanted.includes(name) || compressed > MAX_METADATA_BYTES) continue;
			const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
			const raw = zip.subarray(start, start + compressed);
			const bytes = method === 0 ? raw : method === 8 ? inflateRawSync(raw, { maxOutputLength: MAX_METADATA_BYTES }) : null;
			if (bytes) found.push({ name, text: bytes.toString('utf8') });
		}
	} catch { /* unreadable jar: not declared client-only */ }
	return found;
}

/**
 * True only when the jar's OWN metadata says client-only: Forge/NeoForge `clientSideOnly = true` outside any
 * [[dependencies]] block (dependency `side = "CLIENT"` describes someone else), or Fabric `"environment": "client"`.
 * Comments are ignored and displayTest/IGNORE_* hints are not treated as client-only. Forge never loads such mods on a
 * dedicated server, so excluding them cannot change behaviour.
 */
export function declaresClientOnly(jarPath: string): boolean {
	for (const { name, text } of readJarText(jarPath, METADATA_ENTRIES)) {
		if (name === 'fabric.mod.json') {
			try { if ((JSON.parse(text) as { environment?: unknown }).environment === 'client') return true; } catch { /* malformed */ }
			continue;
		}
		let inDependencies = false;
		for (const raw of text.split(/\r?\n/)) {
			const line = raw.replace(/#.*$/, '').trim();
			const header = /^\[\[?\s*([^\]]+?)\s*\]\]?$/.exec(line);
			if (header) { inDependencies = header[1].startsWith('dependencies'); continue; }
			if (!inDependencies && /^clientSideOnly\s*=\s*true$/i.test(line)) return true;
		}
	}
	return false;
}

/** Env-safe jar names in `modsDir` whose own metadata declares them client-only. */
export function listDeclaredClientOnlyJars(modsDir: string): string[] {
	try {
		return readdirSync(modsDir).filter((name) => isSafeExcludedJar(name) && declaresClientOnly(join(modsDir, name)));
	} catch { return []; }
}
