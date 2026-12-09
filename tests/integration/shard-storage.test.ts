// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildAndSeed, login, openDb, postAction, seedShard, startServer, waitFor, writeFakeDocker } from '../helpers/prod-server';

const ROOT = '/tmp/worldweaver-test-shard-storage';
const BIN = `${ROOT}-bin`;
const ID = 'dddddddd-4444-4444-8444-444444444444';
const LEGACY = join(ROOT, 'shards', 'minecraft', 'legacy-world');
const CURRENT = join(ROOT, 'servers', 'minecraft', 'legacy-world');
let server;
let session: string;

const FAKE_DOCKER = `case "$1" in
  inspect)
    if [ "$2" = "ww-${ID}" ]; then printf '[{"Name":"/%s","State":{"Status":"running"},"Config":{"Labels":{}}}]\\n' "$2"; else echo '[]'; exit 1; fi ;;
esac
exit 0
`;

const compose = () => readFileSync(join(CURRENT, 'compose.yaml'), 'utf8');

async function start() {
	expect((await postAction(server.baseUrl, session, `/shards/${ID}?/start`)).status).toBe(200);
	const db = openDb(ROOT);
	try {
		await waitFor(() => db.query("SELECT status FROM operations WHERE shard_id = ? AND kind = 'START_SHARD' ORDER BY created_at DESC LIMIT 1").get(ID)?.status === 'succeeded');
	} finally {
		db.close();
	}
}

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
	buildAndSeed(ROOT);
	writeFakeDocker(BIN, FAKE_DOCKER);
	// A pre-servers/ install: full workspace whose compose.yaml embeds absolute shards/ paths.
	seedShard(ROOT, ID, 'legacy-world');
	mkdirSync(join(ROOT, 'shards', 'minecraft'), { recursive: true });
	renameSync(CURRENT, LEGACY);
	writeFileSync(join(LEGACY, '.env'), 'EULA=TRUE\n', { mode: 0o600 });
	writeFileSync(join(LEGACY, 'compose.yaml'), `services:\n  legacy-world:\n    env_file: ${LEGACY}/.env\n    volumes:\n      - ${LEGACY}/data:/data\n`);
	server = await startServer(ROOT, { PATH: `${BIN}:${process.env.PATH}` });
	session = await login(server.baseUrl);
}, 120000);

afterAll(async () => {
	await server?.stop();
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
});

describe('legacy shards/ storage migration', () => {
	it('moves the workspace on boot and repoints its Compose mounts at servers/', () => {
		expect(existsSync(join(ROOT, 'shards'))).toBe(false);
		expect(compose()).toContain(`env_file: ${CURRENT}/.env\n`);
		expect(compose()).toContain(`- ${CURRENT}/data:/data\n`);
		expect(compose()).not.toContain('/shards/');
	});

	it('Start regenerates a compose.yaml whose env_file or data mount points elsewhere', async () => {
		await start();
		const generated = compose();
		expect(generated).toContain('WORLDWEAVER_RESTART_POLICY');
		expect(generated).toContain('mem_limit: 3072m'); // 2048 MiB heap + headroom
		expect(generated).toContain(`env_file: ${CURRENT}/.env\n`);

		// Otherwise current, but its absolute paths name a workspace that no longer exists.
		writeFileSync(join(CURRENT, 'compose.yaml'), generated.replaceAll(`${CURRENT}/`, '/srv/old-root/servers/minecraft/legacy-world/'));
		await start();
		expect(compose()).toBe(generated);
	}, 30000);

	it('Start makes an existing data/ writable by the UID-1000 game container', async () => {
		chmodSync(join(CURRENT, 'data'), 0o755);
		await start();
		expect(statSync(join(CURRENT, 'data')).mode & 0o777).toBe(0o777);
	}, 30000);
});
