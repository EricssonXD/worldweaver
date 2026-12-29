import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorldweaverError } from '$lib/server/core/errors';
import { EXTRA_MODS_DIRECTORY, EXTRA_MODS_COPY_MANIFEST, MAX_EXTRA_MOD_BYTES, isModFilename, supportsExtraMods, type PackCompatibility, type ModLoader } from '$lib/server/core/extra-mods';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import { assertNoSymlinkComponents } from './path-guard';
import { writeJsonAtomic } from './atomic';
import { readModJar } from './mod-jar';
import { readManifest } from './manifest-repo';

const MAX_EXTRAS = 32;
const LOADER_NAMES = new Map<string, ModLoader>([['fabric-loader', 'fabric'], ['fabric', 'fabric'], ['forge', 'forge'], ['neoforge', 'neoforge'], ['quilt-loader', 'quilt'], ['quilt', 'quilt']]);
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const conflict = (message: string) => new WorldweaverError('SHARD_STATE_CONFLICT', message);

function directory(path: string, create = false): boolean {
	assertNoSymlinkComponents(path);
	try {
		if (lstatSync(path).isDirectory()) return true;
	} catch (err) {
		if (!missing(err)) throw err;
		if (!create) return false;
		mkdirSync(path, { recursive: true, mode: 0o755 });
		return true;
	}
	throw conflict('Managed mod directory is not a real directory');
}

function readBounded(path: string, limit: number): Buffer | null {
	assertNoSymlinkComponents(path);
	let fd: number;
	try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
	catch (err) { if (missing(err)) return null; throw err; }
	try {
		const stat = fstatSync(fd);
		if (!stat.isFile() || stat.size > limit) throw conflict('Managed mod file is not a regular file or exceeds its size limit');
		const buffer = Buffer.alloc(stat.size + 1);
		let offset = 0;
		while (offset < buffer.length) {
			const count = readSync(fd, buffer, offset, buffer.length - offset, null);
			if (!count) break;
			offset += count;
		}
		if (offset !== stat.size) throw conflict('Managed mod file changed while being read');
		return buffer.subarray(0, offset);
	} finally { closeSync(fd); }
}

function readModManifest(path: string): (Record<string, unknown> & { files: string[] }) | null {
	const data = readBounded(path, 2 * 1024 * 1024);
	if (!data) return null;
	try {
		const manifest = JSON.parse(data.toString('utf8'));
		if (Array.isArray(manifest.files) && manifest.files.every((file: unknown) => typeof file === 'string')) return manifest;
	} catch { /* Report a safe error below */ }
	throw conflict('Installed mod ownership could not be verified');
}

/** The image's own install record; null unless it describes the exact pack version the shard is pinned to. */
function readInstalledPack(dataDir: string, shard: ShardManifestV1) {
	const isModrinth = shard.driver === 'minecraft.modrinth';
	const installed = readModManifest(join(dataDir, isModrinth ? '.modrinth-modpack-manifest.json' : '.curseforge-manifest.json'));
	if (!installed || (isModrinth ? installed.versionId !== shard.game.modpackVersionId :
		String(installed.fileId) !== shard.game.curseforgeFileId || installed.slug !== shard.game.curseforgeSlug)) return null;
	return installed;
}

export function installedExtraModPack(dataDir: string, shard: ShardManifestV1): PackCompatibility & { files: string[] } {
	if (!supportsExtraMods(shard)) throw conflict('Extra mods require a pinned Modrinth or CurseForge pack on the managed Minecraft image');
	const isModrinth = shard.driver === 'minecraft.modrinth';
	const installed = readInstalledPack(dataDir, shard);
	if (!installed) throw conflict('Start the pinned pack once to install it, then stop the shard before adding mods');
	const deps = installed.dependencies as Record<string, unknown> | undefined;
	const minecraft = isModrinth ? deps?.minecraft : installed.minecraftVersion;
	const loaders = isModrinth
		? [...LOADER_NAMES].filter(([key]) => typeof deps?.[key] === 'string').map(([, loader]) => loader)
		: typeof installed.modLoaderId === 'string' ? [LOADER_NAMES.get(installed.modLoaderId.split('-')[0].toLowerCase())] : [];
	if (typeof minecraft !== 'string' || !/^[\w.-]{1,40}$/.test(minecraft) || loaders.length !== 1 || !loaders[0]) {
		throw conflict('The installed pack does not declare one supported Minecraft version and loader');
	}
	return { minecraft, loader: loaders[0], files: installed.files };
}

export function listExtraMods(dataDir: string): string[] {
	const path = join(dataDir, EXTRA_MODS_DIRECTORY);
	if (!directory(path)) return [];
	const entries = readdirSync(path, { withFileTypes: true });
	const names = entries.filter((entry) => !(entry.isFile() && /^\.tmp-[\da-f-]{36}$/.test(entry.name)));
	if (names.length > MAX_EXTRAS || names.some((entry) => !entry.isFile() || !isModFilename(entry.name))) {
		throw conflict('Extra mod storage contains an unexpected entry');
	}
	return names.map((entry) => entry.name).sort();
}

const normalized = (name: string) => name.toLowerCase().replace(/\.disabled$/, '');
const copyManifestPath = (dataDir: string) => join(dataDir, 'mods', EXTRA_MODS_COPY_MANIFEST);

// Jars itzg downloaded for us from game.missingModUrls are listed in its manifest too, but are not extras.
function urlJarNames(shard: ShardManifestV1 | null, key: 'missingModUrls' | 'previousMissingModUrls' = 'missingModUrls'): Set<string> {
	const urls = Array.isArray(shard?.game[key]) ? shard.game[key] as unknown[] : [];
	return new Set(urls.flatMap((url) => {
		try {
			return typeof url === 'string' ? [normalized(decodeURIComponent(new URL(url).pathname.split('/').pop() ?? ''))] : [];
		} catch { return []; }
	}));
}

function copyManifest(dataDir: string, shard: ShardManifestV1 | null) {
	const raw = readModManifest(copyManifestPath(dataDir));
	const ignored = urlJarNames(shard);
	// Jars of earlier pack versions stay listed until the container's next install removes them; a staged extra may reuse the name.
	const previous = urlJarNames(shard, 'previousMissingModUrls');
	if (previous.size) {
		for (const name of listExtraMods(dataDir)) previous.delete(normalized(name));
		for (const name of previous) ignored.add(name);
	}
	const urlFiles = raw?.files.filter((file) => ignored.has(normalized(file))) ?? [];
	const files = raw?.files.filter((file) => !ignored.has(normalized(file))) ?? [];
	const manifest = raw && { ...raw, files, urlFiles };
	if (files.length > MAX_EXTRAS || files.some((file) => !isModFilename(file)) || new Set(files.map(normalized)).size !== files.length) {
		throw conflict('Copied extra mod ownership could not be verified');
	}
	return manifest;
}

export function trackedExtraMods(dataDir: string, shard: ShardManifestV1): string[] {
	return copyManifest(dataDir, shard)?.files ?? [];
}

// The file manager only has dataDir, so the shard defaults to the sibling shard.json.
export function assertExtraModPathMutable(dataDir: string, path: string, shard: ShardManifestV1 | null = readManifest(join(dataDir, '..'))): void {
	if (path !== 'mods' && !path.startsWith('mods/')) return;
	const name = path.split('/')[1];
	const staged = listExtraMods(dataDir);
	const manifest = copyManifest(dataDir, shard);
	if ((!name && (staged.length || manifest)) || (name && [...staged, ...(manifest?.files ?? [])].some((file) => normalized(file) === normalized(name)))) {
		throw conflict('Manage extra mods through Settings → Mods');
	}
}

// Disabled pack mods plus client-only jars Worldweaver excluded after a crash; an extra may not reuse either name.
function reservedMods(shard: ShardManifestV1): string[] {
	const excluded = Array.isArray(shard.game.excludedClientMods) ? (shard.game.excludedClientMods as string[]).map((name) => `mods/${name}`) : [];
	return [...(Array.isArray(shard.game.disabledMods) ? shard.game.disabledMods as string[] : []), ...excluded];
}

function assertNotPackOwned(shard: ShardManifestV1, pack: { files: string[] }, names: Iterable<string>): void {
	const disabled = reservedMods(shard);
	const packNames = new Set([...pack.files, ...disabled].filter((path) => typeof path === 'string').map(normalized));
	for (const name of names) {
		if (packNames.has(normalized(`mods/${name}`))) throw conflict('An extra mod filename overlaps a pack-owned mod');
	}
}

function verifiedRuntimeCopy(dataDir: string, name: string, tracked: boolean): boolean {
	const runtime = readBounded(join(dataDir, 'mods', name), MAX_EXTRA_MOD_BYTES);
	if (!runtime) return false;
	if (!tracked || !readBounded(join(dataDir, EXTRA_MODS_DIRECTORY, name), MAX_EXTRA_MOD_BYTES)?.equals(runtime)) {
		throw conflict('An extra mod runtime file does not match its managed source; repair it before starting or removing the mod');
	}
	return true;
}

export function assertExtraModsReady(dataDir: string, shard: ShardManifestV1): void {
	if (!supportsExtraMods(shard)) return;
	const staged = new Set(listExtraMods(dataDir));
	const tracked = new Set(trackedExtraMods(dataDir, shard));
	const files = new Set([...staged, ...tracked]);
	if (!files.size) return;
	assertNotPackOwned(shard, installedExtraModPack(dataDir, shard), files);
	for (const name of files) {
		if (!staged.has(name)) throw conflict('A copied extra mod has no managed source; repair ownership before starting the shard');
		verifiedRuntimeCopy(dataDir, name, tracked.has(name));
	}
}

export function prepareExtraModsMount(dataDir: string, shard: ShardManifestV1): void {
	assertExtraModsReady(dataDir, shard);
	if (supportsExtraMods(shard)) directory(join(dataDir, EXTRA_MODS_DIRECTORY), true);
}

export function assertExtraModsAllowPackUpdate(dataDir: string, shard: ShardManifestV1): void {
	if (listExtraMods(dataDir).length || trackedExtraMods(dataDir, shard).length) {
		throw conflict('Remove extra mods and resolve any unverified runtime copies before updating the pack');
	}
}

/**
 * Make the image install the pinned pack version again on its next start: it only does so when a file it
 * recorded is missing. Deletes nothing the image did not install; the shard must be stopped and backed up.
 */
export function resetInstalledPack(dataDir: string, shard: ShardManifestV1): void {
	if (shard.driver === 'minecraft.ftb') {
		const marker = join(dataDir, '.ftb-installed');
		assertNoSymlinkComponents(marker);
		rmSync(marker, { force: true });
		return;
	}
	const installed = readInstalledPack(dataDir, shard);
	if (!installed) throw conflict('The installed pack files could not be verified. Start the server once to finish installing the pack, then try again');
	// The image ignores missing disabled jars, so they cannot trigger the install.
	const disabled = new Set(reservedMods(shard).map(normalized));
	const packJars = installed.files.filter((file) => /^mods\/[^/\\\0]+\.jar$/i.test(file) && !disabled.has(normalized(file)));
	if (!packJars.length) throw conflict('The installed pack lists no enabled mods to reinstall');
	const urlJars = (copyManifest(dataDir, shard)?.urlFiles ?? []).filter((file) => /^[^/\\\0]+\.jar$/i.test(file)).map((file) => `mods/${file}`);
	assertNoSymlinkComponents(join(dataDir, 'mods'));
	for (const file of new Set([...packJars, ...urlJars])) {
		try { unlinkSync(join(dataDir, file)); }
		catch (err) { if (!missing(err)) throw err; }
	}
}

export function installExtraMod(dataDir: string, shard: ShardManifestV1, filename: string, jar: Buffer): void {
	if (!isModFilename(filename)) throw new WorldweaverError('VALIDATION_FAILED', 'Use a plain .jar filename');
	if (!jar.length || jar.length > MAX_EXTRA_MOD_BYTES) throw new WorldweaverError('VALIDATION_FAILED', 'Mod JAR must be no larger than 15 MiB');
	const extra = readModJar(jar);
	const pack = installedExtraModPack(dataDir, shard);
	const jarLoader = extra.loaders.has(pack.loader) ? pack.loader : pack.loader === 'quilt' ? 'fabric' : pack.loader === 'neoforge' ? 'forge' : pack.loader;
	if (!extra.loaders.has(jarLoader) || (extra.exactMinecraft.size && !extra.exactMinecraft.has(pack.minecraft))) {
		throw new WorldweaverError('VALIDATION_FAILED', `This JAR does not match the pack (${pack.minecraft}, ${pack.loader})`);
	}
	if (extra.clientOnly.has(jarLoader)) throw new WorldweaverError('VALIDATION_FAILED', 'This JAR is marked client-only for the installed loader');
	const extraDir = join(dataDir, EXTRA_MODS_DIRECTORY);
	const modsDir = join(dataDir, 'mods');
	const extras = listExtraMods(dataDir);
	if (extras.length >= MAX_EXTRAS) throw conflict('This shard already has the maximum of 32 extra mods');
	const runtimeNames = directory(modsDir) ? readdirSync(modsDir) : [];
	const disabled = reservedMods(shard);
	if ([...pack.files, ...disabled].some((name) => typeof name === 'string' && normalized(name) === normalized(`mods/${filename}`)) ||
		[...extras, ...runtimeNames, ...trackedExtraMods(dataDir, shard), ...urlJarNames(shard)].some((name) => normalized(name) === normalized(filename))) {
		throw new WorldweaverError('FILE_ALREADY_EXISTS', 'A pack mod, disabled mod, or extra already uses that filename');
	}
	// shortcut: top-level mod descriptors only; add a loader-specific resolver if nested-JAR collisions become common.
	for (const path of [...extras.map((name) => join(extraDir, name)), ...runtimeNames.filter((name) => /\.jar(?:\.disabled)?$/i.test(name)).map((name) => join(modsDir, name))]) {
		// shortcut: skip ID checks for existing JARs over 64 MiB; read just the ZIP directory and descriptors if collisions become common.
		const entry = lstatSync(path, { throwIfNoEntry: false });
		if (entry?.isFile() && entry.size > 64 * 1024 * 1024) continue;
		const data = readBounded(path, 64 * 1024 * 1024);
		if (!data) continue;
		let ids: Set<string>;
		try { ids = readModJar(data, 64 * 1024 * 1024).ids; } catch { continue; }
		if ([...extra.ids].some((id) => ids.has(id))) throw new WorldweaverError('FILE_ALREADY_EXISTS', 'A pack mod, disabled mod, or extra already has the same mod ID');
	}
	assertExtraModsReady(dataDir, shard);
	directory(extraDir, true);
	const temporary = join(extraDir, `.tmp-${crypto.randomUUID()}`);
	writeFileSync(temporary, jar, { flag: 'wx', mode: 0o644 });
	try { linkSync(temporary, join(extraDir, filename)); }
	catch (err) { if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new WorldweaverError('FILE_ALREADY_EXISTS', 'An extra mod already exists'); throw err; }
	finally { unlinkSync(temporary); }
}

export function removeExtraMod(dataDir: string, shard: ShardManifestV1, filename: string): void {
	if (!isModFilename(filename) || !listExtraMods(dataDir).includes(filename)) throw new WorldweaverError('FILE_NOT_FOUND', 'Extra mod not found');
	const manifest = copyManifest(dataDir, shard);
	const tracked = manifest?.files.includes(filename) ?? false;
	if (tracked) assertNotPackOwned(shard, installedExtraModPack(dataDir, shard), [filename]);
	if (verifiedRuntimeCopy(dataDir, filename, tracked)) unlinkSync(join(dataDir, 'mods', filename));
	if (manifest && tracked) {
		const { urlFiles, ...rest } = manifest;
		const files = [...manifest.files.filter((name) => name !== filename), ...urlFiles];
		if (files.length) writeJsonAtomic(copyManifestPath(dataDir), { ...rest, files }, 0o644);
		else unlinkSync(copyManifestPath(dataDir));
	}
	// Keep the source until the tracker cannot delete anything under this name.
	unlinkSync(join(dataDir, EXTRA_MODS_DIRECTORY, filename));
}
