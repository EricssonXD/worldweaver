import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EXTRA_MODS_COPY_MANIFEST, EXTRA_MODS_DIRECTORY } from '../../src/lib/server/core/extra-mods';
import { modJar } from '../helpers/mod-jar';
import { createTestDatabase } from '../../src/lib/server/adapters/persistence/database';
import { claimOperation, createOperation } from '../../src/lib/server/adapters/persistence/operation-store';

const project = resolve(import.meta.dir, '../..');
const id = '91111111-2222-4333-8444-555555555555';
const root = mkdtempSync(join(tmpdir(), 'worldweaver-test-extras-http-'));
const shard = join(root, 'servers', 'minecraft', 'extra-test');
const data = join(shard, 'data');
const dockerState = join(root, 'docker-state');
const downloadLog = join(root, 'downloads');
const providerCalls: URL[] = [];
const onlineJar = modJar('online');
const cfJar = modJar('cf_online');
const dev = process.env.WORLDWEAVER_EXTRA_MODS_DEV_TEST === '1';
let provider: Bun.Server<undefined>;
let server: ChildProcess;
let base: string;
let cookie: string;
let logs = '';
let onExactModrinth: (() => Promise<void>) | undefined;

function hash(algorithm: string, jar: Buffer) { return createHash(algorithm).update(jar).digest('hex'); }

const mrFile = { url: 'https://cdn.modrinth.com/fixtures/online.jar', filename: 'online.jar', size: onlineJar.length, hashes: { sha512: hash('sha512', onlineJar) } };
const mrRelease = { id: 'ver1', project_id: 'mod1', version_number: '1.0', game_versions: ['1.20.1'], loaders: ['fabric'], files: [mrFile] };
const cfFile = { id: 123, modId: 42, fileName: 'cf-online.jar', fileLength: cfJar.length, gameVersions: ['1.20.1', 'Fabric'], downloadUrl: 'https://edge.forgecdn.net/fixtures/cf-online.jar', hashes: [{ algo: 1, value: hash('sha1', cfJar) }] };

beforeAll(async () => {
	if (!dev && !existsSync(join(project, 'build/index.js'))) {
		const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: project });
		if (build.exitCode) throw new Error(build.stderr.toString());
	}
	const setup = Bun.spawnSync(['bun', 'run', 'setup:dev'], { cwd: project, env: { ...process.env, WORLDWEAVER_ROOT: root } });
	if (setup.exitCode) throw new Error(setup.stderr.toString());
	mkdirSync(join(data, 'mods'), { recursive: true });
	mkdirSync(join(shard, 'backups'));
	mkdirSync(join(root, 'bin'));
	writeFileSync(join(data, 'mods', 'pack.jar'), modJar('pack'));
	writeFileSync(join(data, '.modrinth-modpack-manifest.json'), JSON.stringify({ versionId: 'packA', dependencies: { minecraft: '1.20.1', 'fabric-loader': '0.15.0' }, files: ['mods/pack.jar'] }));
	writeFileSync(join(shard, 'shard.json'), JSON.stringify({
		schemaVersion: 1, id, slug: 'extra-test', displayName: 'Extra test shard', driver: 'minecraft.modrinth', createdAt: '2026-01-01T00:00:00Z',
		runtime: { projectName: 'ww-extra-test', containerName: 'ww-extra-test', autoRestart: false, image: 'itzg/minecraft-server:java17', resources: { memoryMb: 2048, cpuLimit: 2, pidsLimit: 512 }, ports: [{ name: 'game', hostPort: 25578, containerPort: 25565, protocol: 'tcp' }] },
		game: { version: 'LATEST', modpackProjectId: 'packP', modpackVersionId: 'packA' }
	}));
	writeFileSync(dockerState, 'exited');
	writeFileSync(join(root, 'bin', 'docker'), `#!/bin/sh
case "$1" in
  inspect)
    state=$(cat "$WW_DOCKER_STATE")
    [ "$state" != unavailable ] || { echo 'docker unavailable' >&2; exit 1; }
    if [ "$2" = --type ]; then printf '%s\n' "$state";
    else printf '[{"Name":"/ww-extra-test","State":{"Status":"%s"},"Config":{"Labels":{}}}]\n' "$state"; fi ;;
  compose|ps|update) exit 0 ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
	provider = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
		const url = new URL(request.url);
		providerCalls.push(url);
		switch (url.pathname) {
			case '/mr/search': return Response.json({ hits: Array.from({ length: 30 }, (_, index) => ({ project_id: `mod${index + 1}`, slug: `mod${index + 1}`, title: 'Fixture Mod', description: 'Adds fixture behavior', project_type: 'mod' })) });
			case '/mr/project/mod1': return Response.json({ id: 'mod1', project_type: 'mod', server_side: 'optional' });
			case '/mr/project/mod1/version': return Response.json([mrRelease, { ...mrRelease, id: 'wrongLoader', loaders: ['forge'] }, { ...mrRelease, id: 'wrongGame', game_versions: ['1.21'] }]);
			case '/mr/version/ver1': await onExactModrinth?.(); return Response.json(mrRelease);
			case '/mr/version/wrongLoader': return Response.json({ ...mrRelease, id: 'wrongLoader', loaders: ['forge'] });
			case '/mr/version/wrongProject': return Response.json({ ...mrRelease, id: 'wrongProject', project_id: 'other' });
			case '/cf/mods/search': return request.headers.get('x-api-key') === 'fixture-key' ? Response.json({ data: [{ id: 42, name: 'Fixture CF Mod', slug: 'fixture' }] }) : new Response(null, { status: 401 });
			case '/cf/mods/42': return Response.json({ data: { id: 42, classId: 6, gameId: 432 } });
			case '/cf/mods/42/files': return Response.json({ data: [cfFile, { ...cfFile, id: 124, downloadUrl: null }] });
			case '/cf/mods/42/files/123': return Response.json({ data: cfFile });
			default: return Response.json({}, { status: 404 });
		}
	} });
	const port = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response() });
	base = `http://127.0.0.1:${port.port}`;
	const serverPort = String(port.port);
	await port.stop(true);
	const pre = join(root, 'fake-artifacts.ts');
	writeFileSync(pre, `import { appendFileSync } from 'node:fs';
const files = new Map([
 ['https://cdn.modrinth.com/fixtures/online.jar', '${onlineJar.toString('base64')}'],
 ['https://edge.forgecdn.net/fixtures/cf-online.jar', '${cfJar.toString('base64')}']
]);
const fetchOriginal = fetch;
globalThis.fetch = (req, options) => {
 const url = String(req);
 const artifact = files.get(url);
 if (artifact) {
   appendFileSync(process.env.WW_DOWNLOAD_LOG, url + '\\n');
   return Promise.resolve(new Response(Buffer.from(artifact, 'base64')));
 }
 return fetchOriginal(req, options);
};
`);
	const args = dev ? ['--preload', pre, './node_modules/vite/bin/vite.js', 'dev', '--host', '127.0.0.1', '--port', serverPort, '--strictPort'] : ['--preload', pre, './build/index.js'];
	server = spawn(process.execPath, args, {
		cwd: project, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
		env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, WORLDWEAVER_ROOT: root, WORLDWEAVER_TEST_MODE: '1',
			WORLDWEAVER_TERMINAL_TRANSPORT: 'legacy', WW_DOCKER_STATE: dockerState, WW_DOWNLOAD_LOG: downloadLog,
			WORLDWEAVER_MODRINTH_BASE_URL: `${provider.url.origin}/mr`, WORLDWEAVER_CURSEFORGE_BASE_URL: `${provider.url.origin}/cf`,
			NODE_ENV: dev ? 'development' : 'production', WORLDWEAVER_DEV_BEHIND_HTTPS_PROXY: '1', HOST: '127.0.0.1', PORT: serverPort, ORIGIN: base, WORLDWEAVER_ORIGINS: base, BODY_SIZE_LIMIT: '16M' }
	});
	server.stderr?.on('data', (chunk) => { logs += chunk; });
	server.stdout?.on('data', (chunk) => { logs += chunk; });
	for (let i = 0; i < 65; i++) {
		if (await fetch(`${base}/health`).then((response) => response.ok, () => false)) break;
		if (server.exitCode !== null || i === 64) throw new Error(`Server did not start:\n${logs}`);
		await Bun.sleep(100);
	}
	const login = await fetch(`${base}/login`, { method: 'POST', headers: { Origin: base, Accept: 'application/json' }, body: new URLSearchParams({ username: 'admin', password: 'admin' }), redirect: 'manual' });
	if (!login.ok) throw new Error(`Login failed (${login.status}): ${await login.text()}\n${logs}`);
	cookie = login.headers.get('set-cookie')!.split(';', 1)[0];
}, 60_000);

afterAll(async () => {
	if (server && server.exitCode === null) {
		const exit = new Promise<void>((done) => server.once('exit', () => done()));
		if (server.pid) process.kill(-server.pid, 'SIGKILL');
		await exit;
	}
	await provider?.stop(true);
	rmSync(root, { recursive: true, force: true });
});

function request(path: string, body?: FormData | URLSearchParams, headers: Record<string, string> = {}) {
	return fetch(`${base}/shards/${id}${path}`, { method: body ? 'POST' : 'GET', headers: { Cookie: cookie, Origin: base, Accept: 'application/json', ...headers }, body, redirect: 'manual' });
}
const endpoint = '/settings/mods';
function upload(filename: string, jar: Buffer<ArrayBuffer> = modJar('uploaded')) {
	const form = new FormData();
	form.set('mode', 'upload');
	form.set('confirm', 'on');
	form.set('jar', new File([jar], filename));
	return request(endpoint, form);
}

describe('extra mods via Settings HTTP', () => {
	it('requires confirmation and a stopped shard; uploads a real JAR, applies on restart, and gates cleanup before pack update', async () => {
		const expired = await request(`${endpoint}?platform=modrinth&q=fixture`, undefined, { Cookie: 'session=expired-fixture' });
		expect(expired.status).toBe(303);
		expect(expired.headers.get('location')).toBe('/login');
		const refresh = await request('/settings', undefined, { Accept: 'text/html' });
		expect(await refresh.text()).toContain('Modify mods');
		const noConfirm = await request(endpoint, new URLSearchParams({ mode: 'remove', filename: 'pack.jar' }));
		expect(noConfirm.status).toBe(400);
		writeFileSync(dockerState, 'running');
		const running = await upload('uploaded.jar');
		expect(running.status).toBe(409);
		expect(await running.json()).toMatchObject({ code: 'SHARD_STATE_CONFLICT' });
		writeFileSync(dockerState, 'unavailable');
		expect((await upload('uploaded.jar')).status).toBe(503);
		writeFileSync(dockerState, 'exited');
		expect((await upload('invalid.jar', Buffer.from('not a jar'))).status).toBe(400);
		expect((await upload('pack.jar')).status).toBe(409);
		expect((await upload('renamed.jar', modJar('pack'))).status).toBe(409);
		const uploaded = await upload('uploaded.jar');
		if (!uploaded.ok) throw new Error(`Upload failed (${uploaded.status}): ${await uploaded.text()}\n${logs}`);
		expect(await uploaded.json()).toEqual({ filename: 'uploaded.jar', removed: false });
		expect(readFileSync(join(data, EXTRA_MODS_DIRECTORY, 'uploaded.jar'))).toEqual(modJar('uploaded'));
		expect(existsSync(join(data, 'mods', 'uploaded.jar'))).toBe(false);
		const settingsHtml = await (await request('/settings', undefined, { Accept: 'text/html' })).text();
		expect(settingsHtml).not.toContain('uploaded.jar');
		const installed = await (await request(`${endpoint}?installed`, undefined, { Accept: 'application/json' })).json();
		expect(installed.extraMods.files).toContain('uploaded.jar');
		expect(installed.mods.map((mod: { filename: string }) => mod.filename)).not.toContain('uploaded.jar');
		const action = { 'x-sveltekit-action': 'true' };
		expect((await request('?/restart', new URLSearchParams(), action)).status).toBe(200);
		const yaml = readFileSync(join(shard, 'compose.yaml'), 'utf8');
		expect(yaml).toContain('MODS: /extras');
		expect(yaml).toContain('read_only: true');
		const jarPath = join(data, 'mods', 'uploaded.jar');
		const tracker = join(data, 'mods', EXTRA_MODS_COPY_MANIFEST);
		writeFileSync(jarPath, modJar('uploaded'));
		writeFileSync(tracker, JSON.stringify({ files: ['uploaded.jar'] }));
		expect(await (await request('?/toggleMod', new URLSearchParams({ filename: 'uploaded.jar' }), action)).json()).toMatchObject({ type: 'failure', status: 409 });
		expect(await (await request('?/update', new URLSearchParams({ targetVersionId: 'packB' }), action)).json()).toMatchObject({ type: 'failure', status: 409 });
		for (const [name, fields] of [
			['edit', { path: 'mods/uploaded.jar', content: 'replacement' }],
			['move', { path: 'mods', destinationDir: 'cart' }],
			['delete', { path: 'mods' }]
		] as const) {
			expect(await (await request(`/files?/${name}`, new URLSearchParams(fields), action)).json()).toMatchObject({ type: 'failure', status: 400 });
		}
		expect(readFileSync(jarPath)).toEqual(modJar('uploaded'));
		const remove = (filename: string) => request(endpoint, new URLSearchParams({ mode: 'remove', confirm: 'on', filename }));
		expect((await remove('pack.jar')).status).toBe(404);
		writeFileSync(jarPath, modJar('unrelated'));
		expect((await remove('uploaded.jar')).status).toBe(409);
		expect(readFileSync(jarPath)).toEqual(modJar('unrelated'));
		writeFileSync(jarPath, modJar('uploaded'));
		expect(await (await remove('uploaded.jar')).json()).toEqual({ filename: 'uploaded.jar', removed: true });
		expect(existsSync(join(data, 'mods', 'pack.jar'))).toBe(true);
		expect(existsSync(join(data, EXTRA_MODS_DIRECTORY, 'uploaded.jar'))).toBe(false);
		expect(existsSync(jarPath)).toBe(false);
		expect(existsSync(tracker)).toBe(false);
		expect((await request('?/restart', new URLSearchParams(), action)).status).toBe(200);
		expect(readFileSync(join(shard, 'compose.yaml'), 'utf8')).toBe(yaml);
	}, 30_000);

	it('blocks lifecycle mutations on HTTP while a restore is queued or running', async () => {
		const db = createTestDatabase(join(root, 'worldweaver.db'));
		const action = { 'x-sveltekit-action': 'true' };
		const blocker = crypto.randomUUID();
		const restore = crypto.randomUUID();
		try {
			createOperation(db, blocker, 'START_SHARD', null, null, null);
			claimOperation(db, blocker); // Keep the single worker from claiming the queued fixture.
			createOperation(db, restore, 'RESTORE', id, 'minecraft', 'extra-test');
			for (const phase of ['queued', 'running']) {
				if (phase === 'running') claimOperation(db, restore);
				for (const name of ['start', 'stop', 'restart']) {
					expect(await (await request(`?/${name}`, new URLSearchParams(), action)).json()).toMatchObject({ type: 'failure', status: 409 });
				}
				expect((await upload('blocked.jar')).status).toBe(409);
			}
			expect(existsSync(join(data, EXTRA_MODS_DIRECTORY, 'blocked.jar'))).toBe(false);
		} finally {
			db.run('DELETE FROM operations WHERE id IN (?, ?)', [blocker, restore]);
			db.close();
		}
	});

	it('bounds discovery and resolves exact compatible Modrinth and configured CurseForge artifacts on the server', async () => {
		const response = await request(`${endpoint}?platform=modrinth&q=fixture`);
		const search = await response.json();
		expect(response.status).toBe(200);
		expect(search.pack).toEqual({ minecraft: '1.20.1', loader: 'fabric' });
		expect(search.results).toHaveLength(12);
		const mrSearch = providerCalls.find((url) => url.pathname === '/mr/search')!;
		expect(mrSearch.searchParams.get('limit')).toBe('12');
		expect(mrSearch.searchParams.get('facets')).toContain('versions:1.20.1');
		expect((await request(`${endpoint}?platform=modrinth&q=${'q'.repeat(101)}`)).status).toBe(400);
		const releases = await (await request(`${endpoint}?platform=modrinth&project=mod1`)).json();
		expect(releases.releases).toEqual([{ id: 'ver1', label: '1.0', filename: 'online.jar', size: onlineJar.length, stable: false }]);
		expect(releases.latest).toBe('ver1');
		expect(search.results[0].link).toMatch(/^https:\/\/modrinth\.com\/mod\/./);
		expect(providerCalls.find((url) => url.pathname === '/mr/project/mod1/version')?.searchParams.get('limit')).toBe('25');
		const install = (platform: string, project: string, release: string) => request(endpoint, new URLSearchParams({ mode: 'online', confirm: 'on', platform, project, release, url: 'https://untrusted.invalid/ignored' }));
		expect((await install('modrinth', 'mod1', 'wrongLoader')).status).toBe(400);
		expect((await install('modrinth', 'mod1', 'wrongProject')).status).toBe(400);
		expect(existsSync(downloadLog)).toBe(false);
		const reached = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		onExactModrinth = () => { reached.resolve(); return resume.promise; };
		const installing = install('modrinth', 'mod1', 'ver1');
		await reached.promise;
		try {
			const restart = await request('?/restart', new URLSearchParams(), { 'x-sveltekit-action': 'true' });
			expect(await restart.json()).toMatchObject({ type: 'failure', status: 409 });
		} finally { resume.resolve(); }
		expect(await (await installing).json()).toEqual({ filename: 'online.jar', removed: false });
		expect(readFileSync(join(data, EXTRA_MODS_DIRECTORY, 'online.jar'))).toEqual(onlineJar);

		expect((await request(`${endpoint}?platform=curseforge&q=fixture`)).status).toBe(503);
		mkdirSync(join(root, 'secrets'), { recursive: true });
		writeFileSync(join(root, 'secrets', 'curseforge-api-key'), 'fixture-key');
		const cfSearch = await (await request(`${endpoint}?platform=curseforge&q=fixture`)).json();
		expect(cfSearch.results[0].project).toBe('42');
		expect(providerCalls.find((url) => url.pathname === '/cf/mods/search')?.searchParams.get('modLoaderType')).toBe('4');
		const cfReleases = await (await request(`${endpoint}?platform=curseforge&project=42`)).json();
		expect(cfReleases.releases).toEqual([{ id: '123', label: 'cf-online.jar', filename: 'cf-online.jar', size: cfJar.length, stable: false }]);
		expect(await (await install('curseforge', '42', '123')).json()).toEqual({ filename: 'cf-online.jar', removed: false });
		expect(readFileSync(join(data, EXTRA_MODS_DIRECTORY, 'cf-online.jar'))).toEqual(cfJar);
		expect(readFileSync(downloadLog, 'utf8').trim().split('\n')).toEqual([mrFile.url, cfFile.downloadUrl]);
	}, 30_000);
});
