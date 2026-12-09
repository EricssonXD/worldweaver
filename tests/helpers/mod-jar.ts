import { crc32, deflateRawSync } from 'node:zlib';

export function modJar(id: string, minecraft = '1.20.1', loader: 'fabric' | 'forge' | 'neoforge' | 'quilt' = 'fabric', environment?: 'client'): Buffer {
	const name = Buffer.from(loader === 'fabric' ? 'fabric.mod.json' : loader === 'quilt' ? 'quilt.mod.json' : loader === 'forge' ? 'META-INF/mods.toml' : 'META-INF/neoforge.mods.toml');
	const contents = Buffer.from(loader === 'fabric'
		? JSON.stringify({ schemaVersion: 1, id, version: '1.0.0', depends: { minecraft }, environment })
		: loader === 'quilt' ? JSON.stringify({ schema_version: 1, quilt_loader: { id, version: '1.0.0' }, minecraft: { environment } })
		: `modLoader="javafml"\n[[mods]] #mandatory\nmodId="${id}"\nversion="1.0.0"\n`);
	const payload = deflateRawSync(contents);
	const local = Buffer.alloc(30);
	local.writeUInt32LE(0x04034b50);
	local.writeUInt16LE(20, 4);
	local.writeUInt16LE(8, 8);
	local.writeUInt32LE(crc32(contents), 14);
	local.writeUInt32LE(payload.length, 18);
	local.writeUInt32LE(contents.length, 22);
	local.writeUInt16LE(name.length, 26);
	const directory = Buffer.alloc(46);
	directory.writeUInt32LE(0x02014b50);
	directory.writeUInt16LE(20, 4);
	directory.writeUInt16LE(20, 6);
	directory.writeUInt16LE(8, 10);
	directory.writeUInt32LE(crc32(contents), 16);
	directory.writeUInt32LE(payload.length, 20);
	directory.writeUInt32LE(contents.length, 24);
	directory.writeUInt16LE(name.length, 28);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50);
	end.writeUInt16LE(1, 8);
	end.writeUInt16LE(1, 10);
	end.writeUInt32LE(directory.length + name.length, 12);
	end.writeUInt32LE(local.length + name.length + payload.length, 16);
	return Buffer.concat([local, name, payload, directory, name, end]);
}
