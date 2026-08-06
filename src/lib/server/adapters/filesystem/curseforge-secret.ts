import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { resolveRoot } from './root';
import { writeTextAtomic } from './atomic';

export const CURSEFORGE_API_KEY_CONTAINER_PATH = '/run/secrets/cf_api_key';

export function curseforgeApiKeyPath(root = resolveRoot()): string {
	return join(root, 'secrets', 'curseforge-api-key');
}

export function readCurseforgeApiKey(root = resolveRoot()): string | null {
	const path = curseforgeApiKeyPath(root);
	if (!existsSync(path)) return null;
	const key = readFileSync(path, 'utf8').trim();
	return key || null;
}

export function writeCurseforgeApiKey(root: string, key: string | null): void {
	const path = curseforgeApiKeyPath(root);
	const value = key?.trim() || null;
	if (!value) {
		try {
			unlinkSync(path);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		}
		return;
	}

	const directory = join(root, 'secrets');
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	chmodSync(directory, 0o700);
	writeTextAtomic(path, `${value}\n`, 0o600);
}
