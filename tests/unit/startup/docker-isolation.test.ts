import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { ISOLATED_DOCKER_HOST } from '../../helpers/isolate-docker';

const printDockerHost = ['sh', '-c', 'printf %s "$DOCKER_HOST"'];

describe.skipIf(process.env.RUN_DOCKER_TESTS === '1')('default test suites are isolated from the host Docker daemon', () => {
	it('forces DOCKER_HOST to an unreachable socket for this process', () => {
		expect(process.env.DOCKER_HOST).toBe(ISOLATED_DOCKER_HOST);
	});

	it('propagates the isolated DOCKER_HOST to every child-process API', async () => {
		expect(Bun.spawnSync(printDockerHost).stdout.toString()).toBe(ISOLATED_DOCKER_HOST);
		expect(Bun.spawnSync({ cmd: printDockerHost }).stdout.toString()).toBe(ISOLATED_DOCKER_HOST);
		expect(await new Response(Bun.spawn(printDockerHost).stdout).text()).toBe(ISOLATED_DOCKER_HOST);
		expect(spawnSync(printDockerHost[0], printDockerHost.slice(1)).stdout.toString()).toBe(ISOLATED_DOCKER_HOST);
	});
});
