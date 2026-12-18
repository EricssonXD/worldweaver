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
	for (const file of ['compose.yaml', 'compose.https.yaml', 'nginx.https.conf']) writeFileSync(join(ROOT, file), 'name: worldweaver\n');
	mkdirSync(join(ROOT, 'state'), { recursive: true });
	// Its helper died with the old container; `docker ps` (fake: no output) finds no helper.
	writeFileSync(join(ROOT, 'state/https-settings-status.json'), JSON.stringify({ state: 'applying', message: 'Starting…' }));
	// A crash mid-pull used to leave this forever, answering every update with 409.
	writeFileSync(join(ROOT, 'state/worldweaver-update.json'), JSON.stringify({ state: 'updating', message: 'Downloading…' }));
	server = await startServer(ROOT, { PATH: `${BIN}:${process.env.PATH}`, DOCKER_GID: '966' });
	session = await login(server.baseUrl);
}, 120000);

afterAll(async () => {
	await server?.stop();
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
});

describe('Worldweaver self-update', () => {
	it('reads update progress without inspecting shards or exposing it anonymously', async () => {
		const file = join(ROOT, 'state/worldweaver-update.json');
		const original = readFileSync(file, 'utf8');
		try {
			const anonymous = await fetch(`${server.baseUrl}/settings/update-status`, { headers: { accept: 'application/json' } });
			expect(anonymous.status).toBe(401);
			for (const state of ['updating', 'restarting', 'complete', 'failed']) {
				writeFileSync(file, JSON.stringify({ state, message: `${state} message` }));
				const before = dockerLog();
				const response = await fetch(`${server.baseUrl}/settings/update-status`, { headers: { cookie: `session=${session}` } });
				expect(response.status).toBe(200);
				expect(response.headers.get('cache-control')).toBe('no-store');
				expect(await response.json()).toMatchObject({ state, message: `${state} message` });
				expect(dockerLog()).toBe(before);
			}
		} finally {
			writeFileSync(file, original);
		}
	});
	it('checks safely without starting an update', async () => {
		const before = dockerLog();
		const response = await fetch(`${server.baseUrl}/settings/update-check`, { headers: { cookie: `session=${session}`, accept: 'application/json' } });
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ latest: null, available: false, error: true });
		expect(dockerLog()).toBe(before);
	});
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

describe('HTTPS settings apply', () => {
	const https = { httpsEnabled: 'on', httpsHost: 'worldweaver.lan', httpsOrigin: 'https://worldweaver.lan:25555', httpsOrigins: 'https://worldweaver.lan:25555' };

	it('clears a dead applying state on boot', async () => {
		await waitFor(() => status('https-settings-status.json').state === 'failed');
		expect(dockerLog()).toContain('ps --quiet --filter label=worldweaver.helper=https-settings-apply');
	});

	it('does not persist settings when the apply fails, so self-update keeps the old config', async () => {
		writeFileSync(FAIL_UP, '');
		try {
			expect((await postAction(server.baseUrl, session, '/settings?/saveHttps', https)).status).toBe(200);
			await waitFor(() => status('https-settings-status.json').state === 'failed');
		} finally {
			rmSync(FAIL_UP);
		}
		expect(existsSync(join(ROOT, 'state/https-settings.json'))).toBe(false);
		expect(existsSync(join(ROOT, 'state/https-settings.env'))).toBe(false);
	}, 30000);

	it('applies through a helper with the host Docker group and commits the settings on success', async () => {
		expect((await postAction(server.baseUrl, session, '/settings?/saveHttps', https)).status).toBe(200);
		await waitFor(() => status('https-settings-status.json').state === 'complete');

		expect(status('https-settings.json')).toMatchObject({ enabled: true, host: 'worldweaver.lan' });
		expect(readFileSync(join(ROOT, 'state/https-settings.env'), 'utf8')).toContain('DOCKER_GID="966"\n');
		expect(existsSync(join(ROOT, 'state/https-settings.pending.json'))).toBe(false);
		expect(dockerLog()).toMatch(/run --detach --rm --name worldweaver-https-settings-apply-[0-9a-f]{8} --label worldweaver.helper=https-settings-apply --user \d+:\d+ --group-add 966 /);
	}, 30000);
});
