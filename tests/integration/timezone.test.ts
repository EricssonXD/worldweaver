// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { buildAndSeed, login, postAction, seedShard, startServer, writeFakeDocker } from '../helpers/prod-server';

const ROOT = '/tmp/worldweaver-test-timezone';
const BIN = `${ROOT}-bin`;
const LOG = `${ROOT}-bin/docker.log`;
const RUNNING = 'aaaaaaaa-1111-4111-8111-111111111111';
const STOPPED = 'bbbbbbbb-2222-4222-8222-222222222222';
let server;
let session: string;
let runningRoot: string;
let stoppedRoot: string;

// Only the RUNNING shard's container exists; every call is logged so the test can see what was recreated.
const FAKE_DOCKER = `echo "$*" >> "${LOG}"
case "$1" in
  inspect)
    if [ "$2" = "ww-${RUNNING}" ]; then printf '[{"Name":"/%s","State":{"Status":"running"},"Config":{"Labels":{}}}]\\n' "$2"; else echo '[]'; exit 1; fi ;;
esac
exit 0
`;

const compose = (shardRoot: string) => readFileSync(`${shardRoot}/compose.yaml`, 'utf8');
const dockerLog = () => readFileSync(LOG, 'utf8');
const save = (timeZone: string, applyMode?: 'defer' | 'restart') =>
	postAction(server.baseUrl, session, '/settings?/saveTimeZone', applyMode ? { timeZone, applyMode } : { timeZone });

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
	buildAndSeed(ROOT);
	writeFakeDocker(BIN, FAKE_DOCKER);
	writeFileSync(LOG, '');
	runningRoot = seedShard(ROOT, RUNNING, 'tz-running');
	stoppedRoot = seedShard(ROOT, STOPPED, 'tz-stopped');
	server = await startServer(ROOT, { PATH: `${BIN}:${process.env.PATH}` });
	session = await login(server.baseUrl);
}, 120000);

afterAll(async () => {
	await server?.stop();
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
});

describe('timezone setting', () => {
	it('rejects an unknown zone without touching shards', async () => {
		const res = await save('Mars/Base');
		expect(res).toMatchObject({ type: 'failure', status: 400 });
		expect(dockerLog()).not.toContain('compose');
	});

	it('defers running shards by default without restarting them, and updates stopped shards', async () => {
		const res = await save('Asia/Tokyo');
		expect(res.type).toBe('success');
		expect(res.data).toContain('tz-running'); // payload lists the deferred shard
		expect(JSON.parse(readFileSync(`${ROOT}/timezone.json`, 'utf8')).override).toBe('Asia/Tokyo');
		expect(compose(stoppedRoot)).toContain('TZ: Asia/Tokyo\n');
		const log = dockerLog();
		expect(log).not.toContain(`--project-name ww-${RUNNING}`);
		expect(log).not.toContain(`--project-name ww-${STOPPED}`);

		// Settings page signals the running shard is pending restart.
		const page = await fetch(`${server.baseUrl}/settings`, { headers: { Cookie: `session=${session}` } });
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain('Pending restart:');
		expect(html).toContain('tz-running');
	});

	it('recreates only the running shard when applyMode=restart is confirmed', async () => {
		const res = await save('Asia/Tokyo', 'restart');
		expect(res.type).toBe('success');
		expect(res.data).toContain('tz-running'); // payload lists the restarted shard
		expect(compose(runningRoot)).toContain('TZ: Asia/Tokyo\n');
		expect(compose(stoppedRoot)).toContain('TZ: Asia/Tokyo\n');
		const log = dockerLog();
		expect(log).toContain(`--project-name ww-${RUNNING} --file ${runningRoot}/compose.yaml up -d`);
		expect(log).not.toContain(`--project-name ww-${STOPPED}`);
	});

	it('is a no-op when saved again, and blank falls back to the detected zone', async () => {
		const before = dockerLog();
		expect((await save('Asia/Tokyo', 'restart')).type).toBe('success');
		expect(dockerLog()).toBe(before);

		await postAction(server.baseUrl, session, '/settings?/detectTimeZone', { timeZone: 'Asia/Hong_Kong' });
		expect((await save('', 'restart')).type).toBe('success');
		expect(compose(runningRoot)).toContain('TZ: Asia/Hong_Kong\n');
		expect(compose(stoppedRoot)).toContain('TZ: Asia/Hong_Kong\n');
	});
});
