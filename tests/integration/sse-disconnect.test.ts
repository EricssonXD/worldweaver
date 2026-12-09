// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { buildAndSeed, login, openDb, postAction, seedShard, startServer, waitFor, writeFakeDocker } from '../helpers/prod-server';

const ROOT = '/tmp/worldweaver-test-sse-disconnect';
const BIN = `${ROOT}-bin`;
const STATE = `${ROOT}-state`;
const ID = 'eeeeeeee-7777-4777-8777-777777777777';
let server;
let session: string;

// Container always running; `logs` ignores SIGTERM and `compose pull` never ends.
const FAKE_DOCKER = `case "$1" in
  inspect) echo x >> "${STATE}/inspects"; printf '[{"Name":"/%s","State":{"Status":"running"},"Config":{"Labels":{}}}]\\n' "$2" ;;
  logs) echo $$ > "${STATE}/logs.pid"; trap '' TERM; while :; do echo "log line"; sleep 0.1; done ;;
  compose) case " $* " in *" pull "*) echo $$ > "${STATE}/pull.pid"; while :; do echo pulling; sleep 0.1; done ;; esac ;;
esac
exit 0
`;

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pidOf = (name: string) => Number(readFileSync(`${STATE}/${name}.pid`, 'utf8'));
const inspects = () => existsSync(`${STATE}/inspects`) ? readFileSync(`${STATE}/inspects`, 'utf8').length : 0;

/** Open an SSE route, read its first chunk, then disconnect. */
async function readThenDisconnect(path: string) {
	const abort = new AbortController();
	const res = await fetch(`${server.baseUrl}${path}`, { headers: { Cookie: `session=${session}` }, signal: abort.signal });
	const first = new TextDecoder().decode((await res.body.getReader().read()).value);
	abort.abort();
	return { res, first };
}

beforeAll(async () => {
	for (const dir of [ROOT, BIN, STATE]) rmSync(dir, { recursive: true, force: true });
	buildAndSeed(ROOT);
	writeFakeDocker(BIN, FAKE_DOCKER);
	mkdirSync(STATE, { recursive: true });
	seedShard(ROOT, ID, 'sse-test');
	server = await startServer(ROOT, { PATH: `${BIN}:${process.env.PATH}` });
	session = await login(server.baseUrl);
}, 120000);

afterAll(async () => {
	await server?.stop();
	for (const name of ['logs', 'pull']) try { process.kill(pidOf(name), 'SIGKILL'); } catch {}
	for (const dir of [ROOT, BIN, STATE]) rmSync(dir, { recursive: true, force: true });
});

describe('SSE routes on client disconnect', () => {
	it('/status stops polling docker inspect', async () => {
		const { res, first } = await readThenDisconnect(`/shards/${ID}/status`);
		expect(res.headers.get('x-accel-buffering')).toBe('no');
		expect(first).toContain('event: state\ndata: running');
		await Bun.sleep(300);
		const after = inspects();
		await Bun.sleep(4500); // > two 2s poll intervals
		expect(inspects()).toBe(after);
	}, 10000);

	it('/logs kills a docker logs process that ignores SIGTERM', async () => {
		const { first } = await readThenDisconnect(`/shards/${ID}/logs`);
		expect(first).toContain('data: log line');
		const pid = pidOf('logs');
		await waitFor(() => !alive(pid), 5000);
	}, 10000);

	it('/pull survives a disconnect and Cancel still stops the startup', async () => {
		expect((await postAction(server.baseUrl, session, `/shards/${ID}?/start`)).status).toBe(200);
		await waitFor(() => existsSync(`${STATE}/pull.pid`));
		expect((await readThenDisconnect(`/shards/${ID}/pull`)).first).toContain('data: ');
		// A fresh subscriber still gets the buffered progress.
		expect((await readThenDisconnect(`/shards/${ID}/pull`)).first).toContain('Pulling Docker images');

		expect((await postAction(server.baseUrl, session, `/shards/${ID}?/cancel`)).status).toBe(200);
		const op = () => {
			const db = openDb(ROOT);
			try { return db.query("SELECT status, error_code FROM operations WHERE kind = 'START_SHARD'").get(); }
			finally { db.close(); }
		};
		expect(await waitFor(() => op()?.status === 'failed' && op())).toMatchObject({ error_code: 'CANCELLED' });
		const pid = pidOf('pull');
		await waitFor(() => !alive(pid), 5000);
	}, 20000);

	it('logged no controller errors', () => {
		expect(server.stderr.join('')).not.toMatch(/Invalid state|Controller is already closed|TypeError/);
	});
});
