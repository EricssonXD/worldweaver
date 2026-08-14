// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// WW-057: prove shard data survives container recreation.
// Fake-docker E2E against the real production server: create → start →
// write a marker under /data → remove the container only → start again →
// verify marker and the compose bind-mount survived.
// ponytail: fake docker instead of a real multi-GB itzg pull; the
// app-side invariant (workspace/data never wiped across start cycles)
// is what can regress here. Add a real-Docker run when CI has an image cache.

const PROJECT_ROOT = resolve(import.meta.dir, '../..');
const TEST_ROOT = '/tmp/worldweaver-persistence-test';
const FAKE_DOCKER_DIR = '/tmp/worldweaver-persistence-bin';
const FAKE_STATE_DIR = '/tmp/worldweaver-persistence-state';
const PORT = 5298 + Math.floor(Math.random() * 100);

let server: ReturnType<typeof spawn>;
let baseUrl: string;

function waitForServer(url: string, maxRetries = 40): Promise<void> {
	return new Promise((resolvePromise, reject) => {
		let attempts = 0;
		const tryFetch = () => {
			attempts++;
			fetch(url)
				.then((r) => {
					if (r.status === 200) resolvePromise();
					else setTimeout(tryFetch, 500);
				})
				.catch(() => {
					if (attempts >= maxRetries) reject(new Error(`Server not ready after ${maxRetries} attempts`));
					else setTimeout(tryFetch, 500);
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
  ps) exit 0 ;;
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
  update) ;;
  *) printf 'fake docker %s\\n' "$*" ;;
esac
exit 0
`);
	chmodSync(fakeDocker, 0o755);

	const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: PROJECT_ROOT });
	if (build.exitCode !== 0) throw new Error(`Build failed: ${build.stderr.toString()}`);

	const seed = Bun.spawnSync(['bun', 'run', 'setup:dev'], {
		cwd: PROJECT_ROOT,
		env: { ...process.env, WORLDWEAVER_ROOT: TEST_ROOT }
	});
	if (seed.exitCode !== 0) throw new Error(`Setup script failed: ${seed.stderr.toString()}`);

	baseUrl = `http://127.0.0.1:${PORT}`;
	server = spawn(process.execPath, ['./build/index.js'], {
		cwd: PROJECT_ROOT,
		env: {
			...process.env,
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

	const chunks = [];
	server.stderr.on('data', (d) => chunks.push(d.toString()));
	server.stderr.on('end', () => {
		if (chunks.length) console.log('Server stderr:', chunks.join(''));
	});

	await waitForServer(`${baseUrl}/health`);
}, 60000);

afterAll(() => {
	try { server.kill('SIGTERM'); } catch {}
	rmSync(TEST_ROOT, { recursive: true, force: true });
	rmSync(FAKE_DOCKER_DIR, { recursive: true, force: true });
	rmSync(FAKE_STATE_DIR, { recursive: true, force: true });
});

describe('Paper shard persistence across container recreation', () => {
	it('data survives remove-container + start from the same workspace', async () => {
		const login = await fetch(`${baseUrl}/login`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded',
				Origin: baseUrl,
				Accept: 'application/json'
			},
			body: 'username=admin&password=admin',
			redirect: 'manual'
		});
		const session = login.headers.get('set-cookie')?.match(/session=([^;]+)/)?.[1];
		expect(session).toBeTruthy();
		const headers = {
			Cookie: `session=${session}`,
			Origin: baseUrl,
			'Content-Type': 'application/x-www-form-urlencoded',
			Accept: 'text/html'
		};

		const slug = `persist-${Date.now()}`;
		const create = await fetch(`${baseUrl}/shards/new`, {
			method: 'POST',
			headers,
			body: new URLSearchParams({
				driver: 'minecraft.paper',
				displayName: 'Persistence Test',
				slug,
				minecraftVersion: '1.21.1',
				memoryMb: '2048',
				cpuLimit: '2',
				port: '25581',
				onlineMode: 'on'
			}),
			redirect: 'manual'
		});
		expect(create.status).toBe(303);

		const shardsPage = await fetch(`${baseUrl}/shards`, { headers: { Cookie: `session=${session}` } });
		const shardId = (await shardsPage.text()).match(/href="\/shards\/([0-9a-f-]+)"/)?.[1];
		expect(shardId).toBeTruthy();
		const shardRoot = `${TEST_ROOT}/servers/minecraft/${slug}`;
		const dataDir = `${shardRoot}/data`;
		const composeFile = `${shardRoot}/compose.yaml`;

		// 1. Start the shard and wait until the UI reports running.
		const start = await fetch(`${baseUrl}/shards/${shardId}?/start`, {
			method: 'POST', headers, body: '', redirect: 'manual'
		});
		expect(start.status).toBe(200);

		let html = '';
		for (let attempt = 0; attempt < 20 && !html.includes('>running<'); attempt++) {
			await new Promise((r) => setTimeout(r, 150));
			html = await (await fetch(`${baseUrl}/shards/${shardId}`, { headers: { Cookie: `session=${session}` } })).text();
		}
		expect(html).toContain('>running<');

		// 2. Create a recognizable change under /data.
		expect(existsSync(dataDir)).toBe(true);
		const marker = `persistence-marker-${Date.now()}`;
		writeFileSync(`${dataDir}/marker.txt`, marker);

		// 3. Remove the container only (external `docker compose down`), keep the workspace.
		const down = Bun.spawnSync(['docker', 'compose', '--project-name', `ww-${shardId}`, '--file', composeFile, 'down'], {
			env: { ...process.env, PATH: `${FAKE_DOCKER_DIR}:${process.env.PATH ?? ''}` }
		});
		expect(down.exitCode).toBe(0);

		// 4. Start again from the same Compose/workspace.
		const start2 = await fetch(`${baseUrl}/shards/${shardId}?/start`, {
			method: 'POST', headers, body: '', redirect: 'manual'
		});
		expect(start2.status).toBe(200);

		html = '';
		for (let attempt = 0; attempt < 20 && !html.includes('>running<'); attempt++) {
			await new Promise((r) => setTimeout(r, 150));
			html = await (await fetch(`${baseUrl}/shards/${shardId}`, { headers: { Cookie: `session=${session}` } })).text();
		}
		expect(html).toContain('>running<');

		// 5. Data survived: marker intact, and the regenerated compose still mounts the same data dir.
		expect(readFileSync(`${dataDir}/marker.txt`, 'utf8')).toBe(marker);
		expect(readFileSync(composeFile, 'utf8')).toContain(`${dataDir}:/data`);
	}, 30000);
});
