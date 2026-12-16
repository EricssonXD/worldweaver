import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';

describe('Makefile commands', () => {
	test('default command shows help without starting a server or release', () => {
		const result = spawnSync('make', [], { encoding: 'utf8' });
		expect(result.status).toBe(0);
		expect(result.stdout).toContain('make dev');
		expect(result.stdout).toContain('make release patch');
	});
	test('dev starts the existing dev script', () => {
		const result = spawnSync('make', ['--no-print-directory', '-n', 'dev'], { encoding: 'utf8' });
		expect(result.status).toBe(0);
		expect(result.stdout.trim()).toBe('bun run dev');
	});

	test('release patch invokes the existing release script once without publishing', () => {
		const result = spawnSync('make', ['--no-print-directory', '-n', 'release', 'patch'], { encoding: 'utf8' });
		expect(result.status).toBe(0);
		expect(result.stdout.trim()).toBe('./scripts/release.sh patch\n:');
	});
});
