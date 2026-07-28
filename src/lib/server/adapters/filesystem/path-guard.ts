import { resolve, relative } from 'node:path';
import { realpathSync, existsSync, lstatSync } from 'node:fs';
import { WorldweaverError } from '$lib/server/core/errors';

export function assertInside(base: string, candidate: string): string {
	const resolvedBase = resolve(base);
	const resolved = resolve(resolvedBase, candidate);
	const rel = relative(resolvedBase, resolved);

	if (rel.startsWith('..') || rel === '' || resolved === resolvedBase) {
		throw new WorldweaverError(
			'PATH_OUTSIDE_ROOT',
			`Path "${candidate}" resolves outside "${base}"`
		);
	}

	return resolved;
}

export function assertNoSymlinkComponents(filePath: string): void {
	const parts = filePath.split('/').filter(Boolean);
	let accumulated = '';

	for (const part of parts) {
		accumulated += '/' + part;
		if (existsSync(accumulated)) {
			try {
				const stat = lstatSync(accumulated);
				if (stat.isSymbolicLink()) {
					throw new WorldweaverError(
						'PATH_SYMLINK_ESCAPE',
						`Path component "${accumulated}" is a symbolic link`
					);
				}
			} catch (e) {
				if (e instanceof WorldweaverError) throw e;
			}
		}
	}
}

export function assertRealPathInRoot(root: string, filePath: string): void {
	if (!existsSync(filePath)) {
		throw new WorldweaverError('PATH_OUTSIDE_ROOT', `Path does not exist: ${filePath}`);
	}

	const real = realpathSync(filePath);
	const rel = relative(root, real);

	if (rel.startsWith('..')) {
		throw new WorldweaverError(
			'PATH_OUTSIDE_ROOT',
			`Path "${filePath}" resolves outside root "${root}"`
		);
	}
}
