// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { rmSync } from 'node:fs';
import { buildAndSeed, login, postAction, seedShard, startServer, writeFakeDocker } from '../helpers/prod-server';

const ROOT = '/tmp/worldweaver-test-modrinth-update';
const BIN = `${ROOT}-bin`;
const ID = 'cccccccc-7777-4777-8777-777777777777';
let server;
let upstream;
let session: string;

beforeAll(async () => {
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
	buildAndSeed(ROOT);
	writeFakeDocker(BIN, `[ "$1" = inspect ] && { echo '[]'; exit 1; }\nexit 0\n`);
	seedShard(ROOT, ID, 'update-pack'); // Modrinth shard, modpackProjectId abc123
	upstream = Bun.serve({
		port: 0,
		fetch(request) {
			const path = new URL(request.url).pathname;
			const version = (id: string, project: string) => ({ id, project_id: project, version_number: '2.0.0', game_versions: ['1.21.1'], loaders: ['fabric'], date_published: '2026-01-01T00:00:00Z', files: [{ url: 'https://cdn.example/p.mrpack', filename: 'p.mrpack', hashes: {}, size: 1 }] });
			if (path === '/v2/project/abc123/version') return Response.json([version('ver-new', 'abc123')]);
			if (path === '/v2/version/ver-foreign') return Response.json(version('ver-foreign', 'other-project'));
			return new Response('not found', { status: 404 });
		}
	});
	server = await startServer(ROOT, {
		PATH: `${BIN}:${process.env.PATH}`,
		WORLDWEAVER_TEST_MODE: '1',
		WORLDWEAVER_MODRINTH_BASE_URL: `http://127.0.0.1:${upstream.port}/v2`
	});
	session = await login(server.baseUrl);
}, 120000);

afterAll(async () => {
	await server?.stop();
	upstream?.stop(true);
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(BIN, { recursive: true, force: true });
});

describe('Modrinth catalog routes', () => {
	it('loads versions from the URL the settings page requests', async () => {
		const headers = { Cookie: `session=${session}` };
		expect((await fetch(`${server.baseUrl}/shards/${ID}/settings`, { headers })).status).toBe(200);
		// Same URL as loadUpdateVersions() in src/routes/shards/[id]/settings/+page.svelte.
		const res = await fetch(`${server.baseUrl}/shards/new/modrinth/versions?project=${encodeURIComponent('abc123')}&platform=modrinth`, { headers });
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([expect.objectContaining({ versionId: 'ver-new', platform: 'modrinth', projectId: 'abc123' })]);
	});

	it('rejects creating a shard from a version that belongs to another project', async () => {
		const res = await postAction(server.baseUrl, session, '/shards/new', {
			driver: 'minecraft.modpack', modpackPlatform: 'modrinth', displayName: 'Mismatch', slug: 'mismatch',
			modpackProjectId: 'abc123', modpackVersionId: 'ver-foreign', memoryMb: '4096', cpuLimit: '2', port: '0'
		});
		expect(res.status).toBe(400);
		expect(JSON.stringify(res.data)).toContain('does not belong to the selected pack');
	});
});
