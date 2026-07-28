import { writeFileSync, readFileSync, existsSync, unlinkSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface SetupTokenStore {
	writeHash(root: string, hash: string): void;
	readHash(root: string): string | null;
	deleteHash(root: string): void;
}

function tokenPath(root: string): string {
	return `${root}/secrets/setup-token.sha256`;
}

export const setupTokenStore: SetupTokenStore = {
	writeHash(root: string, hash: string): void {
		const path = tokenPath(root);
		const dir = dirname(path);
		if (!existsSync(dir)) {
			mkdirSync(dir, { recursive: true, mode: 0o700 });
		}
		writeFileSync(path, hash + '\n', { mode: 0o600, encoding: 'utf-8' });
	},

	readHash(root: string): string | null {
		const path = tokenPath(root);
		if (!existsSync(path)) return null;
		return readFileSync(path, 'utf-8').trim();
	},

	deleteHash(root: string): void {
		const path = tokenPath(root);
		if (existsSync(path)) unlinkSync(path);
	}
};
