// @ts-nocheck — integration test, not part of SvelteKit build
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { existsSync, rmSync } from 'node:fs';
import { buildAndSeed, login, postAction, seedShard, startServer, writeFakeDocker } from '../helpers/prod-server';

const ROOT = `/tmp/worldweaver-test-streaming-${process.pid}`;
const BIN = `${ROOT}-bin`;
const ID = 'eeeeeeee-7777-4777-8777-777777777777';
const DOCKER_FINISHED = `${BIN}/finished`;
let server;
let session;

beforeAll(async () => {
	buildAndSeed(ROOT);
	seedShard(ROOT, ID, 'streaming-test');
	writeFakeDocker(BIN, `sleep 2\ntouch ${DOCKER_FINISHED}\nexit 0\n`);
	server = await startServer(ROOT, { PATH: `${BIN}:${process.env.PATH}` });
	session = await login(server.baseUrl);
}, 120000);

afterAll(async () => {
	await server?.stop();
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
});

it.each(['/shards', `/shards/${ID}`])('streams client navigation data before Docker completes: %s', async (path) => {
	rmSync(DOCKER_FINISHED, { force: true });
	const response = await fetch(`${server.baseUrl}${path}/__data.json`, {
		headers: { Cookie: `session=${session}` }, signal: AbortSignal.timeout(15000)
	});
	expect(response.status).toBe(200);
	const reader = response.body!.getReader();
	const first = await reader.read();
	expect(first.done).toBe(false);
	expect(new TextDecoder().decode(first.value)).toContain('streaming-test');
	expect(existsSync(DOCKER_FINISHED)).toBe(false);
	let rest = '';
	while (true) {
		const chunk = await reader.read();
		if (chunk.done) break;
		rest += new TextDecoder().decode(chunk.value);
	}
	expect(existsSync(DOCKER_FINISHED)).toBe(true);
	expect(rest).toContain('"type":"chunk"');
}, 20000);

it('shows running status without waiting for Docker stats and retains mutation checks', async () => {
	writeFakeDocker(BIN, `case "$1" in
  inspect) echo '[{"Name":"/ww-${ID}","State":{"Status":"running"}}]' ;;
  ps) echo '{"Names":"ww-${ID}","State":"running","Labels":"worldweaver.managed=true,worldweaver.shard-id=${ID},worldweaver.shard-type=minecraft.modrinth,worldweaver.shard-slug=streaming-test"}' ;;
  stats) sleep 2; echo '{"CPUPerc":"20%","MemUsage":"512MiB / 2GiB","MemPerc":"25%"}' ;;
esac\n`);
	const headers = { Cookie: `session=${session}` };
	for (const path of ['/shards', `/shards/${ID}`]) {
		const response = await fetch(`${server.baseUrl}${path}`, { headers, signal: AbortSignal.timeout(1500) });
		expect(response.status).toBe(200);
		expect(await response.text()).toContain('running');
	}
	const response = await fetch(`${server.baseUrl}/shards/${ID}/stats`, { headers });
	expect(await response.json()).toMatchObject({ stats: { cpuPercent: 10, memoryMb: 512 } });
	const action = await postAction(server.baseUrl, session, `/shards/${ID}?/setAutoRestart`, { autoRestart: 'on' });
	expect(action.status).toBe(200);
}, 15000);

it('renders dashboard and shard controls on the server', async () => {
	const response = await fetch(`${server.baseUrl}/shards`, { headers: { Cookie: `session=${session}` } });
	expect(response.status).toBe(200);
	const dashboard = await response.text();
	expect(dashboard).toContain('Your servers');
	expect(dashboard).toContain('streaming-test');
	const detail = await fetch(`${server.baseUrl}/shards/${ID}`, { headers: { Cookie: `session=${session}` } });
	expect(detail.status).toBe(200);
	const html = await detail.text();
	expect(html).toContain('aria-label="Server terminal"');
	expect(html).toContain('action="?/start"');
	const missing = await fetch(`${server.baseUrl}/shards/not-found`, { headers: { Cookie: `session=${session}` } });
	expect(missing.status).toBe(404);
}, 30000);
