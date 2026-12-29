// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeCurseforgeApiKey } from '../../src/lib/server/adapters/filesystem/curseforge-secret';
import { buildAndSeed, login, openDb, postAction, seedShard, startServer, waitFor, writeFakeDocker } from '../helpers/prod-server';

const ROOT = '/tmp/worldweaver-test-pack-update';
const BIN = `${ROOT}-bin`;
const id = (n: number) => `eeeeeeee-${n}${n}${n}${n}-4${n}${n}${n}-8${n}${n}${n}-eeeeeeeeeeee`;
const PACKS = {
	modrinth: { id: id(1), driver: 'minecraft.modrinth', game: { modpackProjectId: 'abc123', modpackVersionId: 'old' }, field: 'modpackVersionId', next: 'new' },
	curseforge: { id: id(2), driver: 'minecraft.curseforge', game: { curseforgeSlug: 'pack', curseforgeFileId: '100' }, field: 'curseforgeFileId', next: '200' },
	ftb: { id: id(3), driver: 'minecraft.ftb', game: { ftbModpackId: '126', ftbVersionId: '100' }, field: 'ftbVersionId', next: '200' }
};
const UNPINNED = { curseforge: id(4), ftb: id(5) };
const BROKEN = id(6);
const CRASHING = id(7);
const CRASH_STATE = `${BIN}/crashing-state`;
const shardRoots: Record<string, string> = {};
let server;
let upstream;
let session: string;

function seed(shardId: string, slug: string, driver: string, game: object) {
	const shardRoot = seedShard(ROOT, shardId, slug);
	const path = join(shardRoot, 'shard.json');
	const manifest = JSON.parse(readFileSync(path, 'utf8'));
	writeFileSync(path, JSON.stringify({ ...manifest, driver, game: { version: '1.20.1', onlineMode: true, whitelistEnabled: false, ...game } }));
	return shardRoot;
}

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
	buildAndSeed(ROOT);
	writeCurseforgeApiKey(ROOT, 'test-key');
	// Only CRASHING has a container: version 200 damages its world and exits, any other version runs.
	const crashRoot = seed(CRASHING, 'crashing-ftb', 'minecraft.ftb', { ftbModpackId: '126', ftbVersionId: '100' });
	shardRoots.crashing = crashRoot;
	writeFileSync(join(crashRoot, 'data', 'level.dat'), 'old-world');
	writeFileSync(join(crashRoot, '.env'), 'OLD=1\n');
	writeFileSync(join(crashRoot, 'compose.yaml'), 'services: {}\n');
	// Every other docker command succeeds.
	writeFakeDocker(BIN, `case "$*" in
  "inspect ww-${CRASHING}"*)
    if [ -f ${CRASH_STATE} ]; then printf '[{"Name":"/ww-${CRASHING}","State":{"Status":"%s"},"Config":{"Labels":{}}}]\\n' "$(cat ${CRASH_STATE})"; exit 0; fi ;;
  compose*ww-${CRASHING}*" up"*)
    if grep -q FTB_MODPACK_VERSION_ID=200 ${crashRoot}/.env; then echo new-world > ${crashRoot}/data/level.dat; printf exited > ${CRASH_STATE}; else printf running > ${CRASH_STATE}; fi ;;
  compose*ww-${CRASHING}*" stop"*) printf exited > ${CRASH_STATE} ;;
  compose*ww-${CRASHING}*" down"*) rm -f ${CRASH_STATE} ;;
esac
[ "$1" = inspect ] && { echo '[]'; echo 'Error: No such object: fake' >&2; exit 1; }\nexit 0\n`);
	writeFileSync(CRASH_STATE, 'running');
	for (const [name, pack] of Object.entries(PACKS)) shardRoots[name] = seed(pack.id, `pack-${name}`, pack.driver, pack.game);
	seed(UNPINNED.curseforge, 'unpinned-cf', 'minecraft.curseforge', { curseforgeSlug: 'pack' });
	seed(UNPINNED.ftb, 'unpinned-ftb', 'minecraft.ftb', { ftbModpackId: '126' });
	seed(BROKEN, 'broken-ftb', 'minecraft.ftb', { ftbModpackId: '500', ftbVersionId: '1' });

	const modrinth = (versionId: string, date: string) => ({ id: versionId, project_id: 'abc123', version_number: versionId, version_type: 'release', game_versions: ['1.21.1'], loaders: ['fabric'], date_published: date, dependencies: [], files: [{ url: 'https://cdn.example/p.mrpack', filename: 'p.mrpack', hashes: {}, size: 1, primary: true }] });
	const curseforge = (fileId: number, date: string, extra = {}) => ({ id: fileId, displayName: `v${fileId}`, releaseType: 1, gameVersions: ['NeoForge', '1.21.1'], fileDate: date, ...extra });
	const ftb = (versionId: number, released: number, type: string) => ({ id: versionId, name: `v${versionId}`, type, released, targets: [{ name: 'neoforge', type: 'modloader' }, { name: 'minecraft', version: '1.21.1', type: 'game' }] });
	upstream = Bun.serve({
		port: 0,
		fetch(request) {
			const url = new URL(request.url);
			if (url.pathname === '/modrinth/project/abc123/version') return Response.json([modrinth('new', '2026-02-01T00:00:00Z'), modrinth('old', '2026-01-01T00:00:00Z')]);
			if (url.pathname === '/curseforge/mods/search' && url.searchParams.get('slug') === 'pack') return Response.json({ data: [{ id: 77, slug: 'pack', name: 'Pack' }] });
			if (url.pathname === '/curseforge/mods/77/files') return Response.json({ data: [curseforge(300, '2026-03-01T00:00:00Z', { isServerPack: true }), curseforge(200, '2026-02-01T00:00:00Z'), curseforge(100, '2026-01-01T00:00:00Z')] });
			if (url.pathname === '/ftb/ftb/126') return Response.json({ versions: [ftb(100, 1700000000, 'release'), ftb(200, 1710000000, 'release'), ftb(300, 1720000000, 'archived')] });
			return new Response('not found', { status: 404 });
		}
	});
	const base = `http://localhost:${upstream.port}`;
	server = await startServer(ROOT, {
		PATH: `${BIN}:${process.env.PATH}`,
		WORLDWEAVER_TEST_MODE: '1',
		WORLDWEAVER_MODRINTH_BASE_URL: `${base}/modrinth`,
		WORLDWEAVER_CURSEFORGE_BASE_URL: `${base}/curseforge`,
		WORLDWEAVER_FTB_BASE_URL: `${base}/ftb`
	});
	session = await login(server.baseUrl);
}, 120000);

afterAll(async () => {
	await server?.stop();
	upstream?.stop(true);
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
});

const check = (shardId: string, headers = { Cookie: `session=${session}` }) => fetch(`${server.baseUrl}/shards/${shardId}/pack-update`, { headers, redirect: 'manual' });
const updates = (shardId: string) => {
	const db = openDb(ROOT);
	try { return db.query("SELECT status, message, error_code, details_json FROM operations WHERE shard_id = ? AND kind = 'UPDATE_SHARD'").all(shardId); }
	finally { db.close(); }
};

describe('modpack update check and action', () => {
	it('refuses both without a session', async () => {
		const res = await check(PACKS.ftb.id, {});
		expect([302, 303, 401, 403]).toContain(res.status);
		expect(await res.text()).not.toContain('versionId');
		await fetch(`${server.baseUrl}/shards/${PACKS.ftb.id}?/update`, { method: 'POST', headers: { Origin: server.baseUrl, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'targetVersionId=200', redirect: 'manual' });
		expect(updates(PACKS.ftb.id)).toEqual([]);
	});

	it('answers null for unpinned packs, 404 for unknown shards and 502 when the catalog fails', async () => {
		for (const shardId of Object.values(UNPINNED)) {
			const res = await check(shardId);
			expect([res.status, await res.json()]).toEqual([200, null]);
		}
		expect((await check(id(9))).status).toBe(404);
		const broken = await check(BROKEN);
		expect(broken.status).toBe(502);
		expect((await broken.json()).message).toBeString();
	});

	it('rejects updating unpinned packs', async () => {
		for (const shardId of Object.values(UNPINNED)) {
			const res = await postAction(server.baseUrl, session, `/shards/${shardId}?/update`, { targetVersionId: '200' });
			expect(res.status).toBe(400);
			expect(res.data).toContain('pinned to an exact version');
			expect(updates(shardId)).toEqual([]);
		}
	});

	it('rolls a crashing update back to the previous world, configuration and running server', async () => {
		const read = () => ['shard.json', '.env', 'compose.yaml', 'data/level.dat'].map((name) => readFileSync(join(shardRoots.crashing, name), 'utf8'));
		const before = read();
		expect((await postAction(server.baseUrl, session, `/shards/${CRASHING}?/update`, { targetVersionId: '200' })).status).toBe(303);
		const op = await waitFor(() => !['queued', 'running'].includes(updates(CRASHING)[0].status) && updates(CRASHING)[0]);
		expect(op).toMatchObject({ status: 'failed', error_code: 'READINESS_TIMEOUT' });
		expect(op.message).toContain('The previous version was restored and the server was started again.');
		expect(read()).toEqual(before);
		expect(readFileSync(CRASH_STATE, 'utf8')).toBe('running');
	}, 30000);

	it('remembers a dismissed version and still lists it in settings', async () => {
		const manifest = () => JSON.parse(readFileSync(join(shardRoots.ftb, 'shard.json'), 'utf8'));
		const before = manifest();
		const dismiss = (shardId: string, versionId: string) => postAction(server.baseUrl, session, `/shards/${shardId}?/dismissUpdate`, { versionId });
		expect((await dismiss(PACKS.ftb.id, 'bad id!')).status).toBe(400);
		expect((await dismiss(UNPINNED.ftb, '200')).status).toBe(400);
		expect(manifest()).toEqual(before);

		expect((await dismiss(PACKS.ftb.id, '200')).status).toBe(200);
		expect(manifest()).toEqual({ ...before, game: { ...before.game, dismissedPackVersionId: '200' } });
		const headers = { Cookie: `session=${session}` };
		expect(await (await fetch(`${server.baseUrl}/shards/${PACKS.ftb.id}`, { headers })).text()).toContain('dismissedPackVersionId:"200"');
		const list = await (await fetch(`${server.baseUrl}/shards/${PACKS.ftb.id}/pack-update?versions`, { headers })).json();
		expect(list).toMatchObject([{ versionId: '200', newer: true, installed: false }, { versionId: '100', newer: false, installed: true }]);
	});

	it('offers the version picker for every pack platform', async () => {
		for (const shardId of [...Object.values(PACKS).map((pack) => pack.id), UNPINNED.ftb]) {
			const res = await fetch(`${server.baseUrl}/shards/${shardId}/settings`, { headers: { Cookie: `session=${session}` } });
			expect(res.status).toBe(200);
			const html = await res.text();
			expect(html).toContain('Pack version');
			expect(html).not.toContain('Remove extra mods and resolve');
			expect(html.includes('needs a server pinned to an exact pack version')).toBe(shardId === UNPINNED.ftb);
		}
	});

	it('reinstalls the installed version only when asked to', async () => {
		const marker = join(shardRoots.ftb, 'data', '.ftb-installed');
		writeFileSync(marker, '100');
		const post = (body: object) => postAction(server.baseUrl, session, `/shards/${PACKS.ftb.id}?/update`, body);
		expect((await post({ targetVersionId: '100' })).status).toBe(409);
		expect((await post({ targetVersionId: '200', reinstall: 'true' })).status).toBe(409);
		expect(updates(PACKS.ftb.id)).toEqual([]);

		expect((await post({ targetVersionId: '100', reinstall: 'true' })).status).toBe(303);
		const op = await waitFor(() => !['queued', 'running'].includes(updates(PACKS.ftb.id)[0].status) && updates(PACKS.ftb.id)[0]);
		expect(op).toMatchObject({ status: 'succeeded', message: 'Modpack will be reinstalled on the next start' });
		expect(existsSync(marker)).toBe(false);
	}, 30000);

	for (const [name, pack] of Object.entries(PACKS)) {
		it(`finds and queues the ${name} update`, async () => {
			const res = await check(pack.id);
			expect(res.status).toBe(200);
			expect(await res.json()).toMatchObject({ versionId: pack.next, minecraftVersion: '1.21.1' });

			expect((await postAction(server.baseUrl, session, `/shards/${pack.id}?/update`, { targetVersionId: pack.next })).status).toBe(303);
			const op = updates(pack.id).at(-1);
			expect(JSON.parse(op.details_json)).toEqual({ targetVersionId: pack.next });
			// Modrinth goes on to download the .mrpack from its real CDN, so only the others run to the end here.
			if (name === 'modrinth') return;
			expect(await waitFor(() => !['queued', 'running'].includes(updates(pack.id).at(-1).status) && updates(pack.id).at(-1))).toMatchObject({ status: 'succeeded' });
			expect(JSON.parse(readFileSync(join(shardRoots[name], 'shard.json'), 'utf8')).game).toMatchObject({ [pack.field]: pack.next, version: '1.21.1' });
			expect(await (await check(pack.id)).json()).toBeNull();
		}, 30000);
	}
});
