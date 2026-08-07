import { existsSync, mkdirSync, chmodSync } from 'node:fs';
import { realpathSync } from 'node:fs';
import { WORLDWEAVER_ROOT_DEFAULT } from '$lib/shared/constants';
import { WorldweaverError } from '$lib/server/core/errors';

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

export function ensureDirectories(root: string): void {
	const dirs = [
		root,
		`${root}/shards`,
		`${root}/shards/minecraft`,
		`${root}/shards/corekeeper`,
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
