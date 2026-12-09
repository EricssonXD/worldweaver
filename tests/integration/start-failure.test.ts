// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { rmSync, writeFileSync } from 'node:fs';
import { buildAndSeed, login, openDb, postAction, seedShard, startServer, waitFor, writeFakeDocker } from '../helpers/prod-server';

const ROOT = '/tmp/worldweaver-test-start-failure';
const BIN = `${ROOT}-bin`;
const FAIL_FLAG = `${ROOT}-bin/fail-update`;
const A = 'aaaaaaaa-1111-4111-8111-111111111111';
const B = 'bbbbbbbb-2222-4222-8222-222222222222';
let server;
let session: string;

// Container A exists and is running; `docker update` fails while FAIL_FLAG exists.
const FAKE_DOCKER = `case "$1" in
  inspect)
    if [ "$2" = "ww-${A}" ]; then printf '[{"Name":"/%s","State":{"Status":"running"},"Config":{"Labels":{}}}]\\n' "$2"; else echo '[]'; exit 1; fi ;;
  update)
    if [ -f "${FAIL_FLAG}" ]; then echo 'restart policy boom' >&2; exit 1; fi ;;
esac
exit 0
`;

function latest(shardId: string, kind: string) {
	const db = openDb(ROOT);
	try {
		return db.query('SELECT status, message, error_code FROM operations WHERE shard_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 1').get(shardId, kind);
	} finally {
		db.close();
	}
}

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
	buildAndSeed(ROOT);
	writeFakeDocker(BIN, FAKE_DOCKER);
	writeFileSync(FAIL_FLAG, '');
	seedShard(ROOT, A, 'start-fail-a');
	seedShard(ROOT, B, 'start-fail-b');
	server = await startServer(ROOT, { PATH: `${BIN}:${process.env.PATH}` });
	session = await login(server.baseUrl);
}, 120000);

afterAll(async () => {
	await server?.stop();
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
});

describe('Start failure before the background run', () => {
	it('fails the operation, ends /pull, and leaves the worker queue usable', async () => {
		const start = await postAction(server.baseUrl, session, `/shards/${A}?/start`);
		expect(start.status).toBe(200);

		const failed = await waitFor(() => latest(A, 'START_SHARD')?.status === 'failed' && latest(A, 'START_SHARD'));
		expect(failed.message).toContain('restart policy boom');

		const pull = await fetch(`${server.baseUrl}/shards/${A}/pull`, { headers: { Cookie: `session=${session}` }, signal: AbortSignal.timeout(5000) });
		expect(await pull.text()).toContain('event: error\ndata: Docker restart policy update failed');

		// The global worker would stall behind a wedged `running` START_SHARD row.
		expect((await postAction(server.baseUrl, session, `/shards/${B}?/backup`)).status).toBe(200);
		expect((await waitFor(() => !['queued', 'running'].includes(latest(B, 'BACKUP')?.status) && latest(B, 'BACKUP'))).status).toBe('succeeded');
	}, 30000);

	it('retries Start once the failure is fixed', async () => {
		rmSync(FAIL_FLAG);
		expect((await postAction(server.baseUrl, session, `/shards/${A}?/start`)).status).toBe(200);
		expect((await waitFor(() => latest(A, 'START_SHARD')?.status !== 'running' && latest(A, 'START_SHARD'))).status).toBe('succeeded');
	}, 30000);

	it('Cancel fails a running START_SHARD row that no live run owns', async () => {
		const db = openDb(ROOT);
		db.run(`INSERT INTO operations (id, kind, shard_id, shard_type, shard_slug, status, stage, message, created_at)
			VALUES ('cccccccc-3333-4333-8333-333333333333', 'START_SHARD', ?, 'minecraft', 'start-fail-a', 'running', 'pulling', '', ?)`, [A, new Date().toISOString()]);
		db.close();
		expect((await postAction(server.baseUrl, session, `/shards/${A}?/cancel`)).status).toBe(200);
		expect(latest(A, 'START_SHARD')).toMatchObject({ status: 'failed', error_code: 'CANCELLED' });
	});
});
