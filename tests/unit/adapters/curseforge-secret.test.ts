import { afterEach, describe, expect, it } from 'bun:test';
import { existsSync, rmSync, statSync } from 'node:fs';
import { curseforgeApiKeyPath, readCurseforgeApiKey, writeCurseforgeApiKey } from '../../../src/lib/server/adapters/filesystem/curseforge-secret';

const root = `/tmp/worldweaver-test-curseforge-secret-${process.pid}`;

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('CurseForge secret file', () => {
	it('stores one root-level key atomically with private permissions', () => {
		writeCurseforgeApiKey(root, '$2a$10$test-key');
		const path = curseforgeApiKeyPath(root);

		expect(readCurseforgeApiKey(root)).toBe('$2a$10$test-key');
		expect(statSync(path).mode & 0o777).toBe(0o600);

		writeCurseforgeApiKey(root, null);
		expect(readCurseforgeApiKey(root)).toBeNull();
		expect(existsSync(path)).toBe(false);
	});
});
