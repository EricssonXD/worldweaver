import { existsSync, mkdirSync, chmodSync, readdirSync, readFileSync, renameSync, rmdirSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { WORLDWEAVER_ROOT_DEFAULT } from '$lib/shared/constants';
import { WorldweaverError } from '$lib/server/core/errors';
import { writeTextAtomic } from './atomic';

const UNSAFE_ROOTS = ['/', '/etc', '/var', '/dev', '/proc', '/sys'];
const RESERVED_ROOTS = ['/home', '/root'];

export function resolveRoot(envRoot?: string): string {
	const defaultRoot = process.env.NODE_ENV === 'development' ? '/tmp/worldweaver-dev' : WORLDWEAVER_ROOT_DEFAULT;
	const root = envRoot || process.env.WORLDWEAVER_ROOT || defaultRoot;

	if (!root.startsWith('/')) {
		throw new WorldweaverError('PATH_OUTSIDE_ROOT', `Root path must be absolute: ${root}`);
	}

	for (const unsafe of UNSAFE_ROOTS) {
		if (root === unsafe || root.startsWith(unsafe + '/')) {
			throw new WorldweaverError(
				'PATH_OUTSIDE_ROOT',
				`Root path "${root}" is too broad or unsafe`
			);
		}
	}

	if (RESERVED_ROOTS.includes(root)) {
		throw new WorldweaverError(
			'PATH_OUTSIDE_ROOT',
			`Root path "${root}" is too broad or unsafe`
		);
	}

	if (existsSync(root)) {
		const resolved = realpathSync(root);
		if (resolved !== root) {
			throw new WorldweaverError(
				'PATH_SYMLINK_ESCAPE',
				`Root path "${root}" resolves to "${resolved}" via symlink`
			);
		}
	}

	return root;
}

export function shardStorageRoot(root: string): string {
	const servers = join(root, 'servers');
	return existsSync(servers) ? servers : join(root, 'shards');
}

/** Move the old /shards tree into the transparent /servers layout without overwriting data. */
export function migrateShardStorage(root: string): void {
	const legacy = join(root, 'shards');
	const current = join(root, 'servers');
	if (!existsSync(legacy)) return;
	if (!existsSync(current)) {
		renameSync(legacy, current);
	} else {
		for (const entry of readdirSync(legacy, { withFileTypes: true })) {
			if (!entry.isDirectory()) throw new Error(`Cannot migrate ${legacy}: unexpected entry ${entry.name}`);
			const from = join(legacy, entry.name);
			const to = join(current, entry.name);
			if (!existsSync(to)) renameSync(from, to);
			else if (entry.isDirectory()) mergeShardDirectory(from, to);
		}
		if (readdirSync(legacy).length === 0) rmdirSync(legacy);
	}
	rewriteLegacyComposePaths(current, `${legacy}/`, `${current}/`);
}

/** Moved shards keep absolute shards/ env_file and data mounts in compose.yaml; repoint them at servers/. */
function rewriteLegacyComposePaths(current: string, from: string, to: string): void {
	for (const type of readdirSync(current, { withFileTypes: true })) {
		if (!type.isDirectory()) continue;
		for (const shard of readdirSync(join(current, type.name), { withFileTypes: true })) {
			const file = join(current, type.name, shard.name, 'compose.yaml');
			if (!shard.isDirectory() || !existsSync(file)) continue;
			const compose = readFileSync(file, 'utf8');
			if (compose.includes(from)) writeTextAtomic(file, compose.replaceAll(from, to));
		}
	}
}

function mergeShardDirectory(from: string, to: string): void {
	for (const entry of readdirSync(from, { withFileTypes: true })) {
		const source = join(from, entry.name);
		const target = join(to, entry.name);
		if (!existsSync(target)) renameSync(source, target);
		else if (entry.isDirectory()) mergeShardDirectory(source, target);
		else throw new Error(`Cannot migrate shard data: ${target} already exists`);
	}
	if (readdirSync(from).length === 0) rmdirSync(from);
}

export function ensureDirectories(root: string): void {
	const dirs = [
		root,
		`${root}/servers`,
		`${root}/servers/minecraft`,
		`${root}/servers/corekeeper`,
		`${root}/tmp`,
		`${root}/imports`,
		`${root}/trash`,
		`${root}/secrets`,
		`${root}/migration-backups`
	];

	for (const dir of dirs) {
		if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
		if (dir === `${root}/imports`) chmodSync(dir, 0o700);
	}
}

export function isTestRoot(root: string): boolean {
	return !root.startsWith(WORLDWEAVER_ROOT_DEFAULT);
}
