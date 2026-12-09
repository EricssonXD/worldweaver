// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildAndSeed, login, openDb, postAction, seedShard, startServer, waitFor, writeFakeDocker } from '../helpers/prod-server';

const ROOT = '/tmp/worldweaver-test-shard-busy';
const BIN = `${ROOT}-bin`;
const A = 'aaaaaaaa-4444-4444-8444-444444444444';
const B = 'bbbbbbbb-5555-4555-8555-555555555555';
const OP = 'dddddddd-6666-4666-8666-666666666666';
let server;
let session: string;
let shardA: string;

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
	buildAndSeed(ROOT);
	// No containers exist; every other docker command succeeds.
	writeFakeDocker(BIN, `[ "$1" = inspect ] && { echo '[]'; exit 1; }\nexit 0\n`);
	shardA = seedShard(ROOT, A, 'busy-a');
	seedShard(ROOT, B, 'busy-b');
	server = await startServer(ROOT, { PATH: `${BIN}:${process.env.PATH}` });
	session = await login(server.baseUrl);
}, 120000);

afterAll(async () => {
	await server?.stop();
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
});

function setActive(kind: string | null) {
	const db = openDb(ROOT);
	db.run('DELETE FROM operations WHERE id = ?', [OP]);
	// A `running` row the worker did not claim also keeps the worker from starting anything else.
	if (kind) db.run(`INSERT INTO operations (id, kind, shard_id, shard_type, shard_slug, status, stage, message, created_at)
		VALUES (?, ?, ?, 'minecraft', 'busy-a', 'running', 'started', '', ?)`, [OP, kind, A, new Date().toISOString()]);
	db.close();
}

async function mutationStatuses(shardId: string) {
	const upload = new FormData();
	upload.set('path', 'uploaded.txt');
	upload.set('file', new File(['hi'], 'uploaded.txt'));
	const cookie = { Cookie: `session=${session}`, Origin: server.baseUrl };
	return {
		start: (await postAction(server.baseUrl, session, `/shards/${shardId}?/start`)).status,
		stop: (await postAction(server.baseUrl, session, `/shards/${shardId}?/stop`, { level: '3' })).status,
		restore: (await postAction(server.baseUrl, session, `/shards/${shardId}?/restore`, { backupId: 'x', confirm: 'on', slug: shardId === A ? 'busy-a' : 'busy-b' })).status,
		createFile: (await postAction(server.baseUrl, session, `/shards/${shardId}/files?/createFile`, { name: `${shardId}.txt` })).status,
		upload: (await fetch(`${server.baseUrl}/shards/${shardId}/files/upload`, { method: 'POST', headers: cookie, body: upload })).status,
		downloadUrl: (await fetch(`${server.baseUrl}/shards/${shardId}/files/download-from-url`, { method: 'POST', headers: { ...cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'https://example.invalid/x', path: 'x' }) })).status
	};
}

describe('shard mutations during worker operations', () => {
	for (const kind of ['RESTORE', 'UPDATE_SHARD']) {
		it(`returns 409 for Start/Stop/Restore/file writes while ${kind} is active`, async () => {
			setActive(kind);
			expect(await mutationStatuses(A)).toEqual({ start: 409, stop: 409, restore: 409, createFile: 409, upload: 409, downloadUrl: 409 });
			expect(existsSync(join(shardA, 'data', `${A}.txt`))).toBe(false);
			expect(existsSync(join(shardA, 'data', 'uploaded.txt'))).toBe(false);
		});
	}

	it('leaves other shards mutable and never blocks Cancel', async () => {
		setActive('RESTORE');
		// Reaches the startup check instead of the busy 409.
		expect((await postAction(server.baseUrl, session, `/shards/${A}?/cancel`)).data).toContain('No startup is in progress');
		const res = await postAction(server.baseUrl, session, `/shards/${B}/files?/createFile`, { name: 'ok.txt' });
		expect(res.status).toBe(200);
	});

	it('still lets the worker run the busy shard\'s own queued backup', async () => {
		setActive(null);
		expect((await postAction(server.baseUrl, session, `/shards/${A}?/backup`)).status).toBe(200);
		const latest = () => {
			const db = openDb(ROOT);
			try { return db.query("SELECT status, message FROM operations WHERE shard_id = ? AND kind = 'BACKUP'").get(A); }
			finally { db.close(); }
		};
		expect(await waitFor(() => !['queued', 'running'].includes(latest()?.status) && latest())).toMatchObject({ status: 'succeeded' });
		// Idle again: mutations go through.
		expect((await postAction(server.baseUrl, session, `/shards/${A}/files?/createFile`, { name: 'after.txt' })).status).toBe(200);
	}, 30000);
});
