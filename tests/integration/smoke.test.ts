// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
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
  inspect)
    container="$2"
    if [ -f "$state_dir/$container" ]; then
      printf '[{"Name":"/%s","State":{"Status":"running"},"Config":{"Labels":{}}}]\\n' "$container"
    else
      printf '[{"Name":"/%s","State":{"Status":"stopped"},"Config":{"Labels":{}}}]\\n' "$container"
    fi
    ;;
  stats) printf '{"CPUPerc":"0.0%","MemUsage":"1MiB / 2MiB","MemPerc":"0.1%"}\\n' ;;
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

	// Keep primary discovery deterministic while the existing FTB release check remains real.
	upstream = Bun.serve({
		port: UPSTREAM_PORT,
		fetch(request) {
			const url = new URL(request.url);
			if (url.pathname !== '/api/v1/modpacks') return new Response('not found', { status: 404 });
			return new Response(JSON.stringify({
				data: [{
					id: 153236,
					name: "FTB Presents Architect's Exodus",
					slug: 'ftb-presents-architects-exodus',
					summary: 'Integration fixture',
					thumbnail_url: 'https://cdn.example/pack.png',
					page_url: 'https://www.modpackindex.com/modpack/153236/ftb-presents-architects-exodus',
					links: { 'feed-the-beast': 'https://www.feed-the-beast.com/modpacks/127_ftb_presents_architect_s_exodus' },
					curse_info: { curse_id: 1585530 },
					minecraft_versions: [{ name: '1.20.1' }]
				}],
				meta: { current_page: 1, last_page: 1, per_page: 100, total: 1 }
			}), { headers: { 'content-type': 'application/json' } });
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
			WORLDWEAVER_MODPACK_INDEX_BASE_URL: `http://127.0.0.1:${UPSTREAM_PORT}/api/v1`,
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
		const save = await fetch(`${baseUrl}/settings`, { method: 'POST', headers, body: new URLSearchParams({ curseforgeApiKey: key }) });
		expect(save.status).toBe(200);
		const html = await save.text();
		expect(html).toContain('cf-s••••3456');
		expect(html).not.toContain(key);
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
		expect(shardHtml).toContain(`href="/shards/${shardId}/backups"`);
		expect(shardHtml).toContain(`href="/shards/${shardId}/settings"`);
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
		expect(await settingsPage.text()).toContain('Danger zone');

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
		expect(startedHtml).toContain('action="?/cancel"');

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
});
