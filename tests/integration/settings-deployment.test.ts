// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildAndSeed, login, postAction, startServer, waitFor, writeFakeDocker } from '../helpers/prod-server';

const ROOT = '/tmp/worldweaver-test-settings-deployment';
const BIN = `${ROOT}-bin`;
const LOG = `${BIN}/docker.log`;
const FAIL_UP = `${BIN}/fail-up`;
let server;
let session: string;

// Logs every call; `run` executes the helper script locally (its docker calls hit this fake again).
const FAKE_DOCKER = `printf '%s\\n' "$*" >> "${LOG}"
case "$1" in
  inspect) echo 'worldweaver:test' ;;
  run) for arg; do script=$arg; done; sh -euc "$script" ;;
  compose) case " $* " in *" up "*) if [ -f "${FAIL_UP}" ]; then echo 'up boom' >&2; exit 1; fi ;; esac ;;
esac
exit 0
`;

const status = (file: string) => JSON.parse(readFileSync(join(ROOT, 'state', file), 'utf8'));
const dockerLog = () => (existsSync(LOG) ? readFileSync(LOG, 'utf8') : '');

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
	buildAndSeed(ROOT);
	writeFakeDocker(BIN, FAKE_DOCKER);
	writeFileSync(join(ROOT, 'compose.yaml'), 'name: worldweaver\n');
	mkdirSync(join(ROOT, 'state'), { recursive: true });
	// A crash mid-pull used to leave this forever, answering every update with 409.
	writeFileSync(join(ROOT, 'state/worldweaver-update.json'), JSON.stringify({ state: 'updating', message: 'Downloading…' }));
	server = await startServer(ROOT, { PATH: `${BIN}:${process.env.PATH}`, DOCKER_GID: '966' });
	session = await login(server.baseUrl);
}, 120000);

afterAll(() => {
	server?.stop();
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
});

describe('Worldweaver self-update', () => {
	it('recovers a stale updating status on boot and recreates through a detached helper', async () => {
		expect(status('worldweaver-update.json').state).toBe('failed');

		const update = await postAction(server.baseUrl, session, '/settings?/update');
		expect(update.status).toBe(200);
		const done = await waitFor(() => status('worldweaver-update.json').state === 'complete' && status('worldweaver-update.json'));
		expect(done.message).toBe('Worldweaver updated successfully.');

		const log = dockerLog();
		expect(log).toContain(`compose --project-name worldweaver --project-directory ${ROOT} --file ${ROOT}/compose.yaml pull worldweaver`);
		expect(log).toMatch(/run --detach --rm --name worldweaver-update-[0-9a-f]{8} --label worldweaver.helper=update --user \d+:\d+ --group-add 966 /);
		expect(log).toContain(`--file ${ROOT}/compose.yaml up -d --no-deps worldweaver`);
	}, 30000);

	it('records a failed recreate and accepts the next update request', async () => {
		writeFileSync(FAIL_UP, '');
		try {
			expect((await postAction(server.baseUrl, session, '/settings?/update')).status).toBe(200);
			await waitFor(() => status('worldweaver-update.json').state === 'failed');
		} finally {
			rmSync(FAIL_UP);
		}
		expect((await postAction(server.baseUrl, session, '/settings?/update')).status).toBe(200);
		await waitFor(() => status('worldweaver-update.json').state === 'complete');
	}, 30000);
});
