import { describe, it, expect } from 'bun:test';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/**
 * WW-082: Docker compatibility test for the Modrinth image contract.
 * Run with: RUN_DOCKER_TESTS=1 bun test tests/docker
 *
 * Starts a disposable container using the exact env contract from ADR-007
 * with a small server-compatible pack, then asserts the modpack install
 * path is exercised (mods directory populated / server reaches running).
 */
const RUN_DOCKER = process.env.RUN_DOCKER_TESTS === '1';
const IMAGE = 'itzg/minecraft-server:latest';
const TEST_TAG = `worldweaver.test-run=${process.pid}`;
// A small, server-compatible Fabric modpack known to install quickly.
const PROJECT_ID = process.env.WW_TEST_MODRINTH_PROJECT ?? '';
const VERSION_ID = process.env.WW_TEST_MODRINTH_VERSION ?? '';

describe.skipIf(!RUN_DOCKER)('Modrinth image contract (docker)', () => {
	it('installs a pinned modpack version', async () => {
		if (!PROJECT_ID || !VERSION_ID) {
			throw new Error('Set WW_TEST_MODRINTH_PROJECT and WW_TEST_MODRINTH_VERSION to run');
		}

		const root = `${tmpdir()}/worldweaver-modrinth-${process.pid}`;
		mkdirSync(join(root, 'data'), { recursive: true });

		const containerName = `ww-test-modrinth-${process.pid}`;
		const envLines = [
			`EULA=TRUE`,
			`TYPE=MODRINTH`,
			`MODRINTH_MODPACK=${PROJECT_ID}`,
			`MODRINTH_VERSION=${VERSION_ID}`,
			`MODRINTH_LOADER=fabric`,
			`VERSION=LATEST`
		];
		writeFileSync(join(root, 'test.env'), envLines.join('\n') + '\n');

		try {
			const run = Bun.spawn([
				'docker', 'run', '--rm', '--name', containerName,
				'--label', TEST_TAG,
				'--env-file', join(root, 'test.env'),
				'-v', `${root}/data:/data`,
				IMAGE
			], { stdout: 'pipe', stderr: 'pipe' });

			// Wait for the container to start installing (bounded).
			const deadline = Date.now() + 30_000;
			let installed = false;
			while (Date.now() < deadline) {
				const files = Bun.spawnSync(['ls', join(root, 'data', 'mods')]);
				if (files.exitCode === 0 && files.stdout.toString().trim().length > 0) {
					installed = true;
					break;
				}
				await new Promise(r => setTimeout(r, 2000));
			}

			run.kill();
			await run.exited;

			expect(installed).toBe(true);
		} finally {
			Bun.spawnSync(['docker', 'rm', '-f', containerName]);
			Bun.spawnSync(['rm', '-rf', root]);
		}
	}, 120_000);
});
