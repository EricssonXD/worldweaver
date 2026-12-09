import { crc32, inflateRawSync } from 'node:zlib';
import { WorldweaverError } from '$lib/server/core/errors';
import { MAX_EXTRA_MOD_BYTES, type ModLoader } from '$lib/server/core/extra-mods';

const DESCRIPTORS: Record<string, ModLoader> = {
	'fabric.mod.json': 'fabric', 'quilt.mod.json': 'quilt', 'META-INF/mods.toml': 'forge',
	'META-INF/neoforge.mods.toml': 'neoforge', 'mcmod.info': 'forge'
};

/** Inspect a JAR without extracting paths or inflating classes and embedded libraries. */
export function readModJar(bytes: Buffer, maxBytes = MAX_EXTRA_MOD_BYTES) {
	const loaders = new Set<ModLoader>();
	const ids = new Set<string>();
	const exactMinecraft = new Set<string>();
	const clientOnly = new Set<ModLoader>();
	try {
		if (bytes.length < 22 || bytes.length > maxBytes) throw new Error();
		let end = bytes.length - 22;
		const minEnd = Math.max(0, end - 65_535);
		while (end >= minEnd && !(bytes.readUInt32LE(end) === 0x06054b50 && end + 22 + bytes.readUInt16LE(end + 20) === bytes.length)) end--;
		if (end < minEnd || bytes.readUInt32LE(end + 4) !== 0) throw new Error();
		const count = bytes.readUInt16LE(end + 10);
		const start = bytes.readUInt32LE(end + 16);
		if (!count || count > 30_000 || count !== bytes.readUInt16LE(end + 8) || start + bytes.readUInt32LE(end + 12) !== end) throw new Error();

		const names = new Set<string>();
		let cursor = start;
		for (let i = 0; i < count; i++) {
			if (cursor + 46 > end || bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error();
			const checksum = bytes.readUInt32LE(cursor + 16);
			const size = bytes.readUInt32LE(cursor + 20);
			const expanded = bytes.readUInt32LE(cursor + 24);
			const length = bytes.readUInt16LE(cursor + 28);
			const local = bytes.readUInt32LE(cursor + 42);
			const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + length);
			const name = nameBytes.toString('utf8');
			const method = bytes.readUInt16LE(cursor + 10);
			const encrypted = (bytes.readUInt16LE(cursor + 8) & 1) !== 0;
			cursor += 46 + length + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
			if (cursor > end || !name || names.has(name) || name.startsWith('/') || /[\\\x00-\x1f]/.test(name) || name.split('/').includes('..') || encrypted || ![0, 8].includes(method)) throw new Error();
			names.add(name);
			if (local + 30 > start || bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(local + 8) !== method) throw new Error();
			const localLength = bytes.readUInt16LE(local + 26);
			const payload = local + 30 + localLength + bytes.readUInt16LE(local + 28);
			if (payload + size > start || !nameBytes.equals(bytes.subarray(local + 30, local + 30 + localLength))) throw new Error();

			const loader = Object.hasOwn(DESCRIPTORS, name) ? DESCRIPTORS[name] : undefined;
			if (!loader) continue;
			if (expanded > 256 * 1024) throw new Error();
			const data = bytes.subarray(payload, payload + size);
			const contents = method === 8 ? inflateRawSync(data, { maxOutputLength: 256 * 1024 }) : data;
			if (contents.length !== expanded || crc32(contents) !== checksum) throw new Error();
			const text = contents.toString('utf8');
			loaders.add(loader);
			if (name.endsWith('.toml')) {
				for (const section of text.split(/^[ \t]*\[\[mods\]\][ \t]*(?:#[^\r\n]*)?\r?$/m).slice(1)) {
					const id = section.split(/^\s*\[/m, 1)[0].match(/^\s*modId\s*=\s*["']([\w.-]+)["']/m)?.[1];
					if (id) ids.add(id);
				}
			} else {
				const mod = JSON.parse(text);
				if ((loader === 'fabric' && mod.environment === 'client') || (loader === 'quilt' && mod.minecraft?.environment === 'client')) clientOnly.add(loader);
				const entries = name === 'mcmod.info' ? (Array.isArray(mod) ? mod : mod.modList ?? []) : [mod.quilt_loader ?? mod];
				for (const item of entries) {
					const id = item.id ?? item.modid;
					if (typeof id === 'string' && /^[\w.-]+$/.test(id)) ids.add(id);
					const version = item.depends?.minecraft ?? item.mcversion;
					if (typeof version === 'string' && /^\d+\.\d+(?:\.\d+)?$/.test(version)) exactMinecraft.add(version);
				}
			}
		}
		if (cursor !== end || loaders.size === 0 || ids.size === 0) throw new Error();
	} catch {
		throw new WorldweaverError('VALIDATION_FAILED', 'File is not a supported Minecraft mod JAR');
	}
	return { ids, loaders, exactMinecraft, clientOnly };
}
