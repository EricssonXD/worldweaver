// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as devalue from 'devalue';
import { actionResultError } from '../../src/lib/client/action-result';
import { buildAndSeed, login, seedShard, startServer, writeFakeDocker } from '../helpers/prod-server';

const ROOT = '/tmp/worldweaver-test-file-browser';
const BIN = `${ROOT}-bin`;
const ID = 'eeeeeeee-8888-4888-8888-888888888888';
let server;
let session: string;
let data: string;

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
	buildAndSeed(ROOT);
	writeFakeDocker(BIN, `[ "$1" = inspect ] && { echo '[]'; exit 1; }\nexit 0\n`);
	data = join(seedShard(ROOT, ID, 'file-browser'), 'data');
	server = await startServer(ROOT, { PATH: `${BIN}:${process.env.PATH}` });
	session = await login(server.baseUrl);
}, 120000);

afterAll(() => {
	server?.stop();
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
});

/** Same request + parsing as submitFileAction() in files/+page.svelte (deserialize = JSON + devalue). */
async function fileAction(action: string, fields: [string, string][]) {
	const form = new FormData();
	for (const [name, value] of fields) form.append(name, value);
	const res = await fetch(`${server.baseUrl}/shards/${ID}/files?/${action}`, {
		method: 'POST',
		body: form,
		headers: { Cookie: `session=${session}`, Origin: server.baseUrl, 'x-sveltekit-action': 'true' }
	});
	const result = JSON.parse(await res.text());
	if (result.data) result.data = devalue.parse(result.data);
	return { ok: res.ok, result };
}

describe('file browser copy/move/delete failures', () => {
	it('surfaces fail() messages that arrive as HTTP 200 and leaves the files untouched', async () => {
		mkdirSync(join(data, 'dest'), { recursive: true });
		writeFileSync(join(data, 'a.txt'), 'source');
		writeFileSync(join(data, 'dest', 'a.txt'), 'existing');

		for (const action of ['copy', 'move']) {
			const { ok, result } = await fileAction(action, [['path', 'a.txt'], ['destinationDir', 'dest']]);
			expect(ok).toBe(true); // the old `!response.ok` check never saw this failure
			expect(result).toMatchObject({ type: 'failure', status: 400 });
			expect(actionResultError(result, 'Copy failed')).toContain('already exists');
		}
		const deleted = await fileAction('delete', [['path', 'missing.txt'], ['path', 'a.txt']]);
		expect(deleted.ok).toBe(true);
		expect(actionResultError(deleted.result, 'Delete failed')).toContain('File not found: missing.txt');

		expect(readFileSync(join(data, 'a.txt'), 'utf8')).toBe('source');
		expect(readFileSync(join(data, 'dest', 'a.txt'), 'utf8')).toBe('existing');
	});

	it('reports success as null so the page clears its clipboard', async () => {
		writeFileSync(join(data, 'b.txt'), 'b');
		const { result } = await fileAction('copy', [['path', 'b.txt'], ['destinationDir', 'dest']]);
		expect(actionResultError(result, 'Copy failed')).toBeNull();
		expect(existsSync(join(data, 'dest', 'b.txt'))).toBe(true);
	});
});
