// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PROJECT_ROOT = resolve(import.meta.dir, '../..');
const TEST_ROOT = '/tmp/worldweaver-smoke-test';
const FAKE_DOCKER_DIR = '/tmp/worldweaver-smoke-bin';
const FAKE_STATE_DIR = '/tmp/worldweaver-smoke-state';
const PORT = 5198 + Math.floor(Math.random() * 100); // avoid port collisions
const UPSTREAM_PORT = 5298 + Math.floor(Math.random() * 100);

let server: ReturnType<typeof spawn>;
let upstream: ReturnType<typeof Bun.serve>;
let baseUrl: string;
const upstreamRequests: string[] = [];

function waitForServer(url: string, maxRetries = 40): Promise<void> {
	return new Promise((resolve, reject) => {
		let attempts = 0;
		const tryFetch = () => {
			attempts++;
			fetch(url)
				.then((r) => {
					if (r.status === 200) resolve();
					else setTimeout(tryFetch, 500);
				})
				.catch(() => {
					if (attempts >= maxRetries) {
						reject(new Error(`Server not ready after ${maxRetries} attempts`));
					} else {
						setTimeout(tryFetch, 500);
					}
				});
		};
		tryFetch();
	});
}

beforeAll(async () => {
	rmSync(TEST_ROOT, { recursive: true, force: true });
	rmSync(FAKE_DOCKER_DIR, { recursive: true, force: true });
	rmSync(FAKE_STATE_DIR, { recursive: true, force: true });
	mkdirSync(TEST_ROOT, { recursive: true });
	mkdirSync(FAKE_DOCKER_DIR, { recursive: true });
	mkdirSync(FAKE_STATE_DIR, { recursive: true });
	const fakeDocker = `${FAKE_DOCKER_DIR}/docker`;
	writeFileSync(fakeDocker, `#!/bin/sh
state_dir="${FAKE_STATE_DIR}"
case "$1" in
  info) [ -f "$state_dir/docker-unavailable" ] && exit 1 ;;
  inspect)
    if [ "$2" = "--format" ]; then
      printf 'fake-worldweaver-image\n'
      exit 0
    fi
    container="$2"
    if [ -f "$state_dir/$container" ]; then
      printf '[{"Name":"/%s","State":{"Status":"running"},"Config":{"Labels":{}}}]\\n' "$container"
    else
      printf '[{"Name":"/%s","State":{"Status":"stopped"},"Config":{"Labels":{}}}]\\n' "$container"
    fi
    ;;
  stats) printf '%s\\n' '{"CPUPerc":"100.0%","MemUsage":"1MiB / 2MiB","MemPerc":"0.1%"}' ;;
  ps)
    for state in "$state_dir"/ww-*; do
      [ -f "$state" ] || continue
      container=$(basename "$state")
      id=$(printf '%s' "$container" | cut -c4-)
      printf '{"Names":"%s","State":"running","Labels":"worldweaver.managed=true,worldweaver.shard-id=%s,worldweaver.shard-type=minecraft.paper,worldweaver.shard-slug=browser-control-test"}\\n' "$container" "$id"
    done
    ;;
  compose)
    compose_file=""
    previous=""
    for arg in "$@"; do
      if [ "$previous" = "--file" ]; then compose_file="$arg"; fi
      previous="$arg"
    done
    container=$(awk '/container_name:/{print $2; exit}' "$compose_file")
    case " $* " in
      *" up "*) sleep 1; touch "$state_dir/$container" ;;
      *" down "*) rm -f "$state_dir/$container" ;;
    esac
    ;;
  run)
    previous=""
    root=""
    for arg in "$@"; do
      if [ "$previous" = "--volume" ]; then
        case "$arg" in
          ${TEST_ROOT}:*) root="\${arg%%:*}" ;;
        esac
      fi
      previous="$arg"
    done
    mkdir -p "$root/state"
    printf '{"state":"complete","message":"HTTPS settings applied."}\\n' > "$root/state/https-settings-status.json"
    ;;
  exec)
    [ "$4" = "stop" ] && rm -f "$state_dir/$2"
    printf 'fake docker %s\\n' "$*"
    ;;
  kill) rm -f "$state_dir/$4" ;;
  *) printf 'fake docker %s\\n' "$*" ;;
esac
exit 0
`);
	chmodSync(fakeDocker, 0o755);

	// Build production server first
	const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: PROJECT_ROOT });
	if (build.exitCode !== 0) {
		throw new Error(`Build failed: ${build.stderr.toString()}`);
	}

	// Seed database with a dev owner (same as bun run setup:dev)
	const seed = Bun.spawnSync(['bun', 'run', 'setup:dev'], {
		cwd: PROJECT_ROOT,
		env: { ...process.env, WORLDWEAVER_ROOT: TEST_ROOT }
	});
	if (seed.exitCode !== 0) {
		throw new Error(`Setup script failed: ${seed.stderr.toString()}`);
	}

	// Verify the setup script actually created an owner
	const verify = Bun.spawnSync(['bun', '-e', `
		const { Database } = require('bun:sqlite');
		const db = new Database('${TEST_ROOT}/worldweaver.db');
		const row = db.query('SELECT COUNT(*) as c FROM owner').get();
		console.log(JSON.stringify(row));
		db.close();
	`]);
	console.log('Seed verify:', verify.stdout.toString().trim());

	const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
	const primaryPack = {
		id: 153236,
		name: "FTB Presents Architect's Exodus",
		slug: 'ftb-presents-architects-exodus',
		summary: 'Integration fixture',
		thumbnail_url: 'https://cdn.example/pack.png',
		page_url: 'https://www.modpackindex.com/modpack/153236/ftb-presents-architects-exodus',
		links: { 'feed-the-beast': 'https://www.feed-the-beast.com/modpacks/127_ftb_presents_architect_s_exodus' },
		curse_info: { curse_id: 1585530 },
		minecraft_versions: [{ name: '1.20.1' }]
	};
	const multiSourcePack = {
		id: 200001,
		name: 'Multi-source Fixture',
		summary: 'All providers',
		page_url: 'https://www.modpackindex.com/modpack/200001/multi-source-fixture',
		links: {
			modrinth: 'https://modrinth.com/modpack/multi-source',
			curseforge: 'https://www.curseforge.com/minecraft/modpacks/multi-source',
			'feed-the-beast': 'https://www.feed-the-beast.com/modpacks/777_multi_source_fixture'
		},
		modrinth_info: { project_id: 'mr-multi', slug: 'multi-source' },
		curse_info: { curse_id: 300001 },
		minecraft_versions: [{ name: '1.20.1' }]
	};
	upstream = Bun.serve({
		port: UPSTREAM_PORT,
		fetch(request) {
			const url = new URL(request.url);
			upstreamRequests.push(`${url.pathname}${url.search}`);
			const query = url.searchParams.get('name') ?? url.searchParams.get('query') ?? url.searchParams.get('searchFilter') ?? url.searchParams.get('term') ?? '';
			if (url.pathname === '/api/v1/modpacks') {
				if (query === 'Fallback-503' || query === 'Outage') return new Response('primary unavailable', { status: 503 });
				if (query === 'Fallback-malformed') return json({ data: {} });
				if (query === 'Empty') return json({ data: [], meta: { current_page: 1, last_page: 1, per_page: 100, total: 0 } });
				if (query === 'Later-page') {
					const page = url.searchParams.get('page');
					return json({
						data: page === '2' ? [{ ...primaryPack, id: 200002, name: 'Later FTB Fixture', links: { 'feed-the-beast': 'https://www.feed-the-beast.com/modpacks/778_later_ftb_fixture' }, curse_info: undefined, minecraft_versions: [{ name: '1.20.1' }] }] : [{ ...primaryPack, id: 200003, name: 'Earlier Modrinth Fixture', links: { modrinth: 'https://modrinth.com/modpack/earlier' }, modrinth_info: { project_id: 'mr-earlier', slug: 'earlier' }, curse_info: undefined }],
						meta: { current_page: Number(page ?? 1), last_page: 2, per_page: 100, total: 2 }
					});
				}
				return json({
					data: [query === 'Multi-source' ? multiSourcePack : primaryPack],
					meta: { current_page: 1, last_page: 1, per_page: 100, total: 1 }
				});
			}

			if (url.pathname === '/modrinth/v2/search') {
				if (query === 'Outage') return new Response('modrinth unavailable', { status: 503 });
				return json({ hits: [{ project_id: query === 'Fallback-malformed' ? 'mr-fallback' : 'mr-search', slug: 'fixture-pack', title: 'Modrinth fallback fixture', description: 'Fallback result', project_type: 'modpack', versions: ['1.20.1'] }], total_hits: 1, offset: 0, limit: 12 });
			}
			if (url.pathname.startsWith('/modrinth/v2/project/')) {
			return json([{ id: 'mr-version-1', project_id: url.pathname.split('/')[4], version_number: '1.0.0', game_versions: ['1.20.1'], loaders: ['fabric'], date_published: '2026-01-01T00:00:00.000Z', files: [{ url: 'https://cdn.example/mr.mrpack', filename: 'mr.mrpack', hashes: {} }] }]);
			}

			if (url.pathname === '/curseforge/v1/mods/search') {
				if (query === 'Outage') return new Response('curseforge unavailable', { status: 503 });
				return json({ data: [{ id: 300001, slug: 'multi-source', name: 'CurseForge fixture', summary: 'Fallback result', latestFilesIndexes: [{ gameVersion: '1.20.1' }] }], pagination: { index: 0, pageSize: 12, totalCount: 1 } });
			}
			if (url.pathname.startsWith('/curseforge/v1/mods/') && url.pathname.endsWith('/files')) {
				return json({ data: [{ id: 300002, displayName: 'CurseForge 1.0.0', gameVersions: ['1.20.1'], fileDate: '2026-01-01T00:00:00.000Z', downloadUrl: 'https://cdn.example/cf.zip' }] });
			}

			if (url.pathname.includes('/ftb/public/modpack/search/')) {
				if (query === 'Outage') return new Response('ftb unavailable', { status: 503 });
				return json({ packs: [{ id: 777, name: 'FTB fixture', synopsis: 'Fallback result', versions: [{ id: 9001, name: '1.0.0', targets: [{ name: 'minecraft', version: '1.20.1' }] }] }], total: 1, limit: 12 });
			}
			if (url.pathname === '/ftb/public/ftb/127' || url.pathname === '/ftb/public/ftb/777' || url.pathname === '/ftb/public/ftb/778') {
				const currentId = url.pathname.endsWith('/778') ? 9002 : url.pathname.endsWith('/127') ? 127001 : 9001;
				return json({ versions: [
					{ id: currentId - 1, name: '0.9.0', released: 1704067200, targets: [{ name: 'minecraft', version: '1.20.1' }] },
					{ id: currentId, name: '1.0.0', released: 1735689600, targets: [{ name: 'minecraft', version: '1.20.1' }] }
				] });
			}
			return new Response('not found', { status: 404 });
		}
	});

	// Set base URL before starting server (needed for ORIGIN env var)
	baseUrl = `http://127.0.0.1:${PORT}`;

	// Start production server
	server = spawn(process.execPath, ['./build/index.js'], {
		cwd: PROJECT_ROOT,
		env: {
			...process.env,
			NODE_ENV: 'test',
			WORLDWEAVER_TEST_MODE: '1',
			WORLDWEAVER_MODPACK_INDEX_BASE_URL: `http://127.0.0.1:${UPSTREAM_PORT}/api/v1`,
			WORLDWEAVER_MODRINTH_BASE_URL: `http://127.0.0.1:${UPSTREAM_PORT}/modrinth/v2`,
			WORLDWEAVER_CURSEFORGE_BASE_URL: `http://127.0.0.1:${UPSTREAM_PORT}/curseforge/v1`,
			WORLDWEAVER_FTB_BASE_URL: `http://127.0.0.1:${UPSTREAM_PORT}/ftb/public`,
			CF_API_KEY: 'integration-test-key',
			PATH: `${FAKE_DOCKER_DIR}:${process.env.PATH ?? ''}`,
			WORLDWEAVER_ROOT: TEST_ROOT,
			WORLDWEAVER_TERMINAL_TRANSPORT: 'legacy',
			ORIGIN: baseUrl,
			PORT: String(PORT),
			HOST: '127.0.0.1'
		},
		stdio: ['ignore', 'pipe', 'pipe'],
		shell: false
	});

	// Log server stderr for debugging
	const chunks = [];
	server.stderr.on('data', (d) => chunks.push(d.toString()));
	server.stderr.on('end', () => {
		if (chunks.length) console.log('Server stderr:', chunks.join(''));
	});

	await waitForServer(`${baseUrl}/health`);
}, 60000);

afterAll(() => {
	try { server.kill('SIGTERM'); } catch {}
	try { upstream?.stop(); } catch {}
	rmSync(TEST_ROOT, { recursive: true, force: true });
	rmSync(FAKE_DOCKER_DIR, { recursive: true, force: true });
	rmSync(FAKE_STATE_DIR, { recursive: true, force: true });
});

describe('smoke tests', () => {
	it('health endpoint returns 200 with setup complete', async () => {
		const res = await fetch(`${baseUrl}/health`);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.status).toBe('ok');
		expect(body.database).toBe('ok');
		expect(body.root).toBe(TEST_ROOT);
		expect(body.setupComplete).toBe(true);
	});

	it('setup page blocked when owner exists', async () => {
		const res = await fetch(`${baseUrl}/setup`);
		expect(res.status).toBe(403);
	});

	it('login page loads', async () => {
		const res = await fetch(`${baseUrl}/login`);
		expect(res.status).toBe(200);
	});

	function loginPost(body: string): Promise<Response> {
		return fetch(`${baseUrl}/login`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
				Origin: baseUrl,
				Accept: 'application/json'
			},
			body,
			redirect: 'manual'
		});
	}

	it('login succeeds with correct credentials', async () => {
		const res = await loginPost('username=admin&password=admin');
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.type).toBe('success');
		const cookie = res.headers.get('set-cookie');
		expect(cookie).toContain('session=');
	});

	it('login fails with wrong password', async () => {
		const res = await loginPost('username=admin&password=WRONG');
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.type).toBe('failure');
		expect(body.status).toBe(401);
	});

	it('login fails with non-existent user', async () => {
		const res = await loginPost('username=nobody&password=admin');
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.type).toBe('failure');
		expect(body.status).toBe(401);
	});

	it('saves the CurseForge key without rendering it', async () => {
		const login = await loginPost('username=admin&password=admin');
		const session = login.headers.get('set-cookie')?.match(/session=([^;]+)/)?.[1];
		const key = 'cf-secret-key-123456';
		const headers = { Cookie: `session=${session}`, Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded' };
		const save = await fetch(`${baseUrl}/settings?/save`, { method: 'POST', headers, body: new URLSearchParams({ curseforgeApiKey: key }) });
		expect(save.status).toBe(200);
		const html = await save.text();
		expect(html).toContain('cf-s••••3456');
		expect(html).not.toContain(key);
		expect(readFileSync(`${TEST_ROOT}/secrets/curseforge-api-key`, 'utf8').trim()).toBe(key);
	});

	it('saves and applies HTTPS settings from Settings', async () => {
		writeFileSync(`${TEST_ROOT}/compose.yaml`, 'name: worldweaver\nservices:\n  worldweaver:\n    container_name: worldweaver\n');
		writeFileSync(`${TEST_ROOT}/compose.https.yaml`, 'services: {}\n');
		writeFileSync(`${TEST_ROOT}/nginx.https.conf`, 'events {}\n');
		const login = await loginPost('username=admin&password=admin');
		const session = login.headers.get('set-cookie')?.match(/session=([^;]+)/)?.[1];
		const response = await fetch(`${baseUrl}/settings?/saveHttps`, {
			method: 'POST',
			headers: { Cookie: `session=${session}`, Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				httpsEnabled: 'on',
				httpsHost: '192.168.50.7',
				httpsBind: '192.168.50.7',
				httpsOrigin: 'https://192.168.50.7:25555',
				httpsOrigins: 'https://192.168.50.7:25555'
			})
		});
		expect(response.status).toBe(200);
		for (let attempt = 0; attempt < 30; attempt++) {
			const status = JSON.parse(readFileSync(`${TEST_ROOT}/state/https-settings-status.json`, 'utf8'));
			if (status.state === 'complete') break;
			await Bun.sleep(50);
		}
		// This fake `run` skips the helper script, so the settings stay staged until its commit step
		// (settings-deployment.test.ts runs the script end to end).
		const settings = JSON.parse(readFileSync(`${TEST_ROOT}/state/https-settings.pending.json`, 'utf8'));
		expect(settings).toMatchObject({ enabled: true, host: '192.168.50.7', origin: 'https://192.168.50.7:25555' });
	});

	it('requires authentication for HTTPS settings', async () => {
		const response = await fetch(`${baseUrl}/settings?/saveHttps`, {
			method: 'POST',
			headers: { Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ httpsEnabled: 'on' }),
			redirect: 'manual'
		});
		expect(response.status).toBe(303);
	});

	it('rejects unsafe HTTPS settings from Settings', async () => {
		const login = await loginPost('username=admin&password=admin');
		const session = login.headers.get('set-cookie')?.match(/session=([^;]+)/)?.[1];
		const response = await fetch(`${baseUrl}/settings?/saveHttps`, {
			method: 'POST',
			headers: { Cookie: `session=${session}`, Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				httpsEnabled: 'on',
				httpsHost: '192.168.50.7;touch',
				httpsBind: '0.0.0.0',
				httpsOrigin: 'https://192.168.50.7:25555',
				httpsOrigins: 'https://192.168.50.7:25555'
			})
		});
		expect(response.status).toBe(200);
		expect((await response.json()).type).toBe('failure');
	});

	it('starts the Worldweaver update from Settings', async () => {
		writeFileSync(`${TEST_ROOT}/compose.yaml`, 'name: worldweaver\nservices:\n  worldweaver:\n    container_name: worldweaver\n');
		const login = await loginPost('username=admin&password=admin');
		const session = login.headers.get('set-cookie')?.match(/session=([^;]+)/)?.[1];
		const response = await fetch(`${baseUrl}/settings?/update`, {
			method: 'POST',
			headers: { Cookie: `session=${session}`, Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded' }
		});
		expect(response.status).toBe(200);
		for (let attempt = 0; attempt < 30; attempt++) {
			const status = JSON.parse(readFileSync(`${TEST_ROOT}/state/worldweaver-update.json`, 'utf8'));
			// This fake docker never runs the detached helper, so the update parks in 'restarting'.
			if (status.state === 'restarting') return;
			await Bun.sleep(50);
		}
		throw new Error('Worldweaver update did not hand off to the restart helper');
	});

	it('dashboard redirects to login when unauthenticated', async () => {
		const res = await fetch(`${baseUrl}/`, { redirect: 'manual' });
		expect(res.status).toBe(303);
		expect(res.headers.get('location')).toBe('/login');
	});

	it('Start control returns a response after starting a shard', async () => {
		const login = await loginPost('username=admin&password=admin');
		const session = login.headers.get('set-cookie')?.match(/session=([^;]+)/)?.[1];
		expect(session).toBeTruthy();
		const headers = {
			Cookie: `session=${session}`,
			Origin: baseUrl,
			'Content-Type': 'application/x-www-form-urlencoded',
			Accept: 'text/html'
		};

		const createPage = await fetch(`${baseUrl}/shards/new?driver=minecraft.modpack`, { headers });
		expect(createPage.status).toBe(200);
		const createHtml = await createPage.text();
		expect(createHtml).toContain('Minecraft Modpack');
		expect(createHtml).toContain('Minecraft Fabric');
		expect(createHtml).toContain('Minecraft NeoForge');
		expect(createHtml).toContain('Search modpacks');
		expect(createHtml).toContain('Use a project URL');

		const draft = new URLSearchParams({
			driver: 'minecraft.modpack',
			displayName: 'Saved World',
			slug: 'saved-world',
			memoryMb: '12288',
			initMemoryMb: '6144',
			cpuLimit: '4',
			port: '25580',
			onlineMode: 'off',
			whitelistEnabled: 'on'
		});
		const draftPage = await fetch(`${baseUrl}/shards/new?${draft}`, { headers });
		expect(draftPage.status).toBe(200);
		const draftHtml = await draftPage.text();
		expect(draftHtml).toContain('value="Saved World"');
		expect(draftHtml).toContain('value="saved-world"');
		expect(draftHtml).toContain('value="12288"');
		expect(draftHtml).toContain('value="6144"');
		expect(draftHtml).toContain('value="25580"');
		expect(draftHtml).toContain('displayName=Saved+World');

		const picker = await fetch(`${baseUrl}/shards/new/modpacks?platform=all`, { headers });
		expect(picker.status).toBe(200);
		const pickerHtml = await picker.text();
		expect(pickerHtml).toContain('Choose a modpack');
		expect(pickerHtml).toContain('All platforms');
		expect(pickerHtml).toContain('Search modpacks');

		const ftbSearch = await fetch(`${baseUrl}/shards/new/modrinth/search?platform=ftb&q=Exodus&limit=12`, { headers });
		expect(ftbSearch.status).toBe(200);
		const ftbBody = await ftbSearch.json();
		expect(ftbBody.errors.ftb).toBeUndefined();
		expect(ftbBody.discoverySource).toBe('modpack-index');
		expect(ftbBody.results[0].title).toBe("FTB Presents Architect's Exodus");
		expect(ftbBody.results[0].installSources).toContainEqual(expect.objectContaining({ platform: 'ftb', projectId: '127' }));

		const missingPlatformVersions = await fetch(`${baseUrl}/shards/new/modrinth/versions?project=127`, { headers });
		expect(missingPlatformVersions.status).toBe(400);

		const ftbVersions = await fetch(`${baseUrl}/shards/new/modrinth/versions?platform=ftb&project=127`, { headers });
		expect(ftbVersions.status).toBe(200);
		const versions = await ftbVersions.json();
		expect(versions.length).toBeGreaterThan(0);
		expect(versions[0]).toMatchObject({ platform: 'ftb', projectId: '127' });

		const create = await fetch(`${baseUrl}/shards/new`, {
			method: 'POST',
			headers,
			body: new URLSearchParams({
				driver: 'minecraft.paper',
				displayName: 'Browser Control Test',
				slug: 'browser-control-test',
				minecraftVersion: '1.21.1',
				memoryMb: '2048',
				initMemoryMb: '1024',
				cpuLimit: '2',
				port: '25571',
				onlineMode: 'on'
			}),
			redirect: 'manual'
		});
		expect(create.status).toBe(303);

		const shardsPage = await fetch(`${baseUrl}/shards`, { headers: { Cookie: `session=${session}` } });
		const html = await shardsPage.text();
		const shardId = html.match(/href="\/shards\/([0-9a-f-]+)"/)?.[1];
		expect(shardId).toBeTruthy();
		expect(html).toContain('href="/shards/');
		const shardPage = await fetch(`${baseUrl}/shards/${shardId}`, { headers: { Cookie: `session=${session}` } });
		expect(shardPage.status).toBe(200);
		const shardHtml = await shardPage.text();
		expect(shardHtml).toContain('action="?/start"');
		expect(shardHtml).toContain('aria-label="Server terminal"');
		expect(shardHtml).toContain('placeholder="Type a command..."');
		expect(shardHtml).toContain(`href="/shards/${shardId}"`);
		expect(shardHtml).toContain(`href="/shards/${shardId}/backups"`);
		expect(shardHtml).toContain(`href="/shards/${shardId}/settings"`);
		expect(shardHtml).not.toContain('href="/shards/undefined');
		expect(shardHtml).toContain('aria-label="Shard navigation"');

		const backupsPage = await fetch(`${baseUrl}/shards/${shardId}/backups`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(backupsPage.status).toBe(200);
		expect(await backupsPage.text()).toContain('Available backups');

		const settingsPage = await fetch(`${baseUrl}/shards/${shardId}/settings`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(settingsPage.status).toBe(200);
		const settingsHtml = await settingsPage.text();
		expect(settingsHtml).toContain('Danger zone');
		expect(settingsHtml).toContain('name="initMemoryMb"');
		expect(settingsHtml).toContain(`action="/shards/${shardId}?/updatePort"`);
		expect(settingsHtml).toContain('name="port"');
		expect(settingsHtml).toContain('value="1024"');
		expect(settingsHtml).toContain('data-slot="select-trigger"');
		expect(settingsHtml).not.toContain('<select');

		const shardRoot = `${TEST_ROOT}/servers/minecraft/browser-control-test`;
		const changePort = (port: string) => fetch(`${baseUrl}/shards/${shardId}?/updatePort`, {
			method: 'POST', headers: { ...headers, Accept: 'application/json' }, body: new URLSearchParams({ port })
		});
		const invalidPort = await changePort('65536');
		expect((await invalidPort.json())).toMatchObject({ type: 'failure', status: 400 });
		writeFileSync(`${FAKE_STATE_DIR}/docker-unavailable`, '');
		expect((await (await changePort('25572')).json())).toMatchObject({ type: 'failure', status: 503 });
		expect(JSON.parse(readFileSync(`${shardRoot}/shard.json`, 'utf8')).runtime.ports[0].hostPort).toBe(25571);
		rmSync(`${FAKE_STATE_DIR}/docker-unavailable`);
		const stoppedPort = await changePort('25572');
		expect(stoppedPort.status).toBe(200);
		expect((await stoppedPort.json()).data).toContain('25572');
		expect(JSON.parse(readFileSync(`${shardRoot}/shard.json`, 'utf8')).runtime.ports[0].hostPort).toBe(25572);
		expect(readFileSync(`${shardRoot}/compose.yaml`, 'utf8')).toContain('25572:25565/tcp');
		expect((await (await fetch(`${baseUrl}/shards/${shardId}/settings`, { headers })).text())).toContain('value="25572"');

		const otherRoot = `${TEST_ROOT}/servers/minecraft/port-conflict-fixture`;
		mkdirSync(otherRoot, { recursive: true });
		const other = JSON.parse(readFileSync(`${shardRoot}/shard.json`, 'utf8'));
		other.id = crypto.randomUUID();
		other.slug = 'port-conflict-fixture';
		other.runtime.containerName = 'ww-port-conflict-fixture';
		other.runtime.projectName = 'ww-port-conflict-fixture';
		other.runtime.ports[0].hostPort = 25573;
		writeFileSync(`${otherRoot}/shard.json`, JSON.stringify(other));
		expect((await (await changePort('25573')).json())).toMatchObject({ type: 'failure', status: 409 });
		expect(JSON.parse(readFileSync(`${shardRoot}/shard.json`, 'utf8')).runtime.ports[0].hostPort).toBe(25572);
		rmSync(otherRoot, { recursive: true });

		const memoryUpdate = await fetch(`${baseUrl}/shards/${shardId}?/updateMemory`, {
			method: 'POST',
			headers,
			body: new URLSearchParams({ memoryMb: '4096', initMemoryMb: '1536' })
		});
		expect(memoryUpdate.status).toBe(200);

		const updatedSettings = await fetch(`${baseUrl}/shards/${shardId}/settings`, { headers });
		expect(await updatedSettings.text()).toContain('value="1536"');

		const restartPolicy = await fetch(`${baseUrl}/shards/${shardId}?/setAutoRestart`, {
			method: 'POST',
			headers,
			body: new URLSearchParams(),
			redirect: 'manual'
		});
		expect(restartPolicy.status).toBe(200);

		const start = await fetch(`${baseUrl}/shards/${shardId}?/start`, {
			method: 'POST',
			headers,
			body: '',
			redirect: 'manual'
		});
		expect(start.status).toBe(200);

		const startedPage = await fetch(`${baseUrl}/shards/${shardId}`, {
			headers: { Cookie: `session=${session}` }
		});
		const startedHtml = await startedPage.text();
		expect(startedHtml).toContain('starting');
		expect(startedHtml).toContain('Force Quit');

		let runningHtml = startedHtml;
		for (let attempt = 0; attempt < 20 && !runningHtml.includes('>running<'); attempt++) {
			await new Promise(resolve => setTimeout(resolve, 150));
			const page = await fetch(`${baseUrl}/shards/${shardId}`, {
				headers: { Cookie: `session=${session}` }
			});
			runningHtml = await page.text();
		}
		expect(runningHtml).toContain('>running<');
		expect(runningHtml).toContain('50.0%');
		const runningList = await fetch(`${baseUrl}/shards`, { headers: { Cookie: `session=${session}` } });
		expect(await runningList.text()).toContain('50.0%');
		const runningPort = await changePort('25574');
		expect(runningPort.status).toBe(200);
		expect((await runningPort.json()).data).toContain('restarted');
		expect(readFileSync(`${shardRoot}/compose.yaml`, 'utf8')).toContain('25574:25565/tcp');
		expect(JSON.parse(readFileSync(`${shardRoot}/shard.json`, 'utf8')).runtime.ports[0].hostPort).toBe(25574);
		expect(startedHtml).toContain('action="?/cancel"');

		const statsResponse = await fetch(`${baseUrl}/shards/${shardId}/stats`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(statsResponse.status).toBe(200);
		expect(await statsResponse.json()).toMatchObject({ stats: { cpuPercent: 50 } });

		const commandResponse = await fetch(`${baseUrl}/shards/${shardId}?/command`, {
			method: 'POST',
			headers: { ...headers, Accept: 'application/json' },
			body: new URLSearchParams({ command: 'list' })
		});
		expect(commandResponse.status).toBe(200);
		const commandResult = await commandResponse.json();
		expect(commandResult.type).toBe('success');
		expect(commandResult.data).toContain('fake docker exec');

		for (const level of [1, 2, 3]) {
			if (level !== 1) {
				const restart = await fetch(`${baseUrl}/shards/${shardId}?/restart`, {
					method: 'POST', headers, body: '', redirect: 'manual'
				});
				expect(restart.status).toBe(200);
			}
			const stop = await fetch(`${baseUrl}/shards/${shardId}?/stop`, {
				method: 'POST',
				headers,
				body: new URLSearchParams({ level: String(level) }),
				redirect: 'manual'
			});
			expect(stop.status).toBe(200);
		}
		const invalidStop = await fetch(`${baseUrl}/shards/${shardId}?/stop`, {
			method: 'POST', headers, body: new URLSearchParams({ level: '4' })
		});
		expect(invalidStop.status).toBe(400);

		const createCancel = await fetch(`${baseUrl}/shards/new`, {
			method: 'POST',
			headers,
			body: new URLSearchParams({
				driver: 'minecraft.paper',
				displayName: 'Cancel Control Test',
				slug: 'cancel-control-test',
				minecraftVersion: '1.21.1',
				memoryMb: '2048',
				cpuLimit: '2',
				port: '25572',
				onlineMode: 'on'
			}),
			redirect: 'manual'
		});
		expect(createCancel.status).toBe(303);
		const cancelList = await fetch(`${baseUrl}/shards`, { headers: { Cookie: `session=${session}` } });
		const cancelId = (await cancelList.text()).match(/href="\/shards\/([0-9a-f-]+)"/)?.[1];
		expect(cancelId).toBeTruthy();

		const startCancel = await fetch(`${baseUrl}/shards/${cancelId}?/start`, {
			method: 'POST', headers, body: '', redirect: 'manual'
		});
		expect(startCancel.status).toBe(200);
		const cancel = await fetch(`${baseUrl}/shards/${cancelId}?/cancel`, {
			method: 'POST', headers, body: '', redirect: 'manual'
		});
		expect(cancel.status).toBe(200);

		let cancelledHtml = '';
		for (let attempt = 0; attempt < 30 && !cancelledHtml.includes('Startup failed: Startup cancelled'); attempt++) {
			await new Promise(resolve => setTimeout(resolve, 150));
			const page = await fetch(`${baseUrl}/shards/${cancelId}`, {
				headers: { Cookie: `session=${session}` }
			});
			cancelledHtml = await page.text();
		}
		expect(cancelledHtml).toContain('Startup failed: Startup cancelled');
		expect(cancelledHtml).toContain('>stopped<');
	}, 15000);

	it('covers bounded source filtering, release handoff, and provider IDs in the manifest', async () => {
		const login = await loginPost('username=admin&password=admin');
		const session = login.headers.get('set-cookie')?.match(/session=([^;]+)/)?.[1];
		const headers = { Cookie: `session=${session}`, Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html' };

		const modrinthUrl = await fetch(`${baseUrl}/shards/new/modpacks/resolve?url=${encodeURIComponent('https://modrinth.com/modpack/fixture-pack')}`, { headers });
		expect(modrinthUrl.status).toBe(200);
		expect(await modrinthUrl.json()).toMatchObject({ title: 'Modrinth fallback fixture', installSource: { platform: 'modrinth', projectId: 'mr-search', projectSlug: 'fixture-pack' } });

		const curseforgeUrl = await fetch(`${baseUrl}/shards/new/modpacks/resolve?url=${encodeURIComponent('https://www.curseforge.com/minecraft/modpacks/multi-source')}`, { headers });
		expect(curseforgeUrl.status).toBe(200);
		expect(await curseforgeUrl.json()).toMatchObject({ installSource: { platform: 'curseforge', projectId: '300001', projectSlug: 'multi-source' } });

		const ftbUrl = await fetch(`${baseUrl}/shards/new/modpacks/resolve?url=${encodeURIComponent('https://www.feed-the-beast.com/modpacks/127_ftb-pack')}`, { headers });
		expect(ftbUrl.status).toBe(200);
		expect(await ftbUrl.json()).toMatchObject({ installSource: { platform: 'ftb', projectId: '127', projectSlug: 'ftb-pack' } });

		upstreamRequests.length = 0;
		const invalidUrl = await fetch(`${baseUrl}/shards/new/modpacks/resolve?url=${encodeURIComponent('https://example.com/modpacks/pack')}`, { headers });
		expect(invalidUrl.status).toBe(400);
		expect(upstreamRequests).toHaveLength(0);

		const multiSource = await fetch(`${baseUrl}/shards/new/modrinth/search?platform=all&q=Multi-source&limit=12`, { headers });
		expect(multiSource.status).toBe(200);
		const multiBody = await multiSource.json();
		expect(multiBody.results).toHaveLength(1);
		expect(multiBody.results[0].installSources).toEqual(expect.arrayContaining([
			expect.objectContaining({ platform: 'modrinth', projectId: 'mr-multi' }),
			expect.objectContaining({ platform: 'curseforge', projectId: '300001' }),
			expect.objectContaining({ platform: 'ftb', projectId: '777' })
		]));

		const laterPage = await fetch(`${baseUrl}/shards/new/modrinth/search?platform=ftb&q=Later-page&limit=12`, { headers });
		expect(laterPage.status).toBe(200);
		const laterBody = await laterPage.json();
		expect(laterBody.results[0].installSources[0]).toMatchObject({ platform: 'ftb', projectId: '778' });
		expect(laterBody.hasNextPage).toBe(false);
		expect(upstreamRequests.some((request) => request.includes('/api/v1/modpacks') && request.includes('page=2'))).toBe(true);

		const modrinthVersions = await fetch(`${baseUrl}/shards/new/modrinth/versions?platform=modrinth&project=mr-multi`, { headers });
		const modrinthBody = await modrinthVersions.json();
		expect(modrinthVersions.status).toBe(200);
		expect(modrinthBody[0]).toMatchObject({ platform: 'modrinth', versionId: 'mr-version-1', projectId: 'mr-multi' });
		const curseforgeVersions = await fetch(`${baseUrl}/shards/new/modrinth/versions?platform=curseforge&project=300001`, { headers });
		expect((await curseforgeVersions.json())[0]).toMatchObject({ platform: 'curseforge', versionId: '300002', projectId: '300001' });
		const ftbVersions = await fetch(`${baseUrl}/shards/new/modrinth/versions?platform=ftb&project=777`, { headers });
		expect((await ftbVersions.json())[0]).toMatchObject({ platform: 'ftb', versionId: '9001', projectId: '777' });

		const create = await fetch(`${baseUrl}/shards/new`, {
			method: 'POST',
			headers,
			body: new URLSearchParams({
				driver: 'minecraft.ftb', displayName: 'U5 FTB Fixture', slug: 'u5-ftb-fixture', minecraftVersion: '1.20.1',
				memoryMb: '2048', cpuLimit: '2', port: '25573', onlineMode: 'on', ftbModpackId: '777', ftbVersionId: '9001'
			}),
			redirect: 'manual'
		});
		expect(create.status).toBe(303);
		const manifest = JSON.parse(readFileSync(`${TEST_ROOT}/servers/minecraft/u5-ftb-fixture/shard.json`, 'utf8'));
		expect(manifest.game).toMatchObject({ ftbModpackId: '777', ftbVersionId: '9001' });

		const incompleteGenericCreate = await fetch(`${baseUrl}/shards/new`, {
			method: 'POST',
			headers,
			body: new URLSearchParams({ driver: 'minecraft.modpack', modpackPlatform: 'ftb', displayName: 'Incomplete FTB Fixture', slug: 'incomplete-ftb-fixture', ftbModpackId: '777' }),
			redirect: 'manual'
		});
		expect(incompleteGenericCreate.status).toBe(400);

		const genericCreate = await fetch(`${baseUrl}/shards/new`, {
			method: 'POST',
			headers,
			body: new URLSearchParams({
				driver: 'minecraft.modpack', modpackPlatform: 'ftb', displayName: 'Generic FTB Fixture', slug: 'generic-ftb-fixture', minecraftVersion: '1.20.1',
				memoryMb: '2048', cpuLimit: '2', port: '25574', onlineMode: 'on', ftbModpackId: '777', ftbVersionId: '9001'
			}),
			redirect: 'manual'
		});
		expect(genericCreate.status).toBe(303);
		const genericManifest = JSON.parse(readFileSync(`${TEST_ROOT}/servers/minecraft/generic-ftb-fixture/shard.json`, 'utf8'));
		expect(genericManifest.driver).toBe('minecraft.ftb');
		expect(genericManifest.game).toMatchObject({ ftbModpackId: '777', ftbVersionId: '9001' });
	});

	it('falls back only on primary failures and returns safe outage responses', async () => {
		const login = await loginPost('username=admin&password=admin');
		const session = login.headers.get('set-cookie')?.match(/session=([^;]+)/)?.[1];
		const headers = { Cookie: `session=${session}`, Origin: baseUrl };

		upstreamRequests.length = 0;
		const fallback = await fetch(`${baseUrl}/shards/new/modrinth/search?platform=all&q=Fallback-503&limit=12`, { headers });
		expect(fallback.status).toBe(200);
		const fallbackBody = await fallback.json();
		expect(fallbackBody.discoverySource).toBe('provider-fallback');
		expect(fallbackBody.results).toHaveLength(3);
		expect(fallbackBody.errors).toEqual({});

		const malformed = await fetch(`${baseUrl}/shards/new/modrinth/search?platform=modrinth&q=Fallback-malformed&limit=12`, { headers });
		expect(malformed.status).toBe(200);
		expect((await malformed.json()).discoverySource).toBe('provider-fallback');

		upstreamRequests.length = 0;
		const empty = await fetch(`${baseUrl}/shards/new/modrinth/search?platform=all&q=Empty&limit=12`, { headers });
		expect(empty.status).toBe(200);
		const emptyBody = await empty.json();
		expect(emptyBody).toMatchObject({ discoverySource: 'modpack-index', results: [], totalHits: 0, hasNextPage: false });
		expect(upstreamRequests).toHaveLength(1);
		expect(upstreamRequests[0]).toContain('/api/v1/modpacks');

		const outage = await fetch(`${baseUrl}/shards/new/modrinth/search?platform=all&q=Outage&limit=12`, { headers });
		expect(outage.status).toBe(502);
		const outageBody = await outage.json();
		expect(outageBody.error).toBe('CATALOG_UNAVAILABLE');
		expect(outageBody.message).toBe('Modpack search is currently unavailable');
		expect(JSON.stringify(outageBody)).not.toContain('primary unavailable');
		expect(JSON.stringify(outageBody)).not.toContain('modrinth unavailable');
	});
});
