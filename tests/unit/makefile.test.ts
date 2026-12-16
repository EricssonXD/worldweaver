import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';

describe('Makefile commands', () => {
	test('dev starts the existing dev script', () => {
		const result = spawnSync('make', ['-n', 'dev'], { encoding: 'utf8' });
		expect(result.status).toBe(0);
		expect(result.stdout.trim()).toBe('bun run dev');
	});

	test('release patch invokes the existing release script once without publishing', () => {
		const result = spawnSync('make', ['-n', 'release', 'patch'], { encoding: 'utf8' });
		expect(result.status).toBe(0);
		expect(result.stdout.trim()).toBe('./scripts/release.sh patch\n:');
	});
});
