// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';

const PROJECT_ROOT = resolve(import.meta.dir, '../..');
const TEST_ROOT = '/tmp/worldweaver-mod-toggles-test';
const FAKE_DOCKER_DIR = '/tmp/worldweaver-mod-toggles-bin';
const FAKE_STATE_DIR = '/tmp/worldweaver-mod-toggles-state';
const PORT = 5398 + Math.floor(Math.random() * 100);

const SLUG = 'mod-toggle-test';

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

function shardRoot(): string {
	return join(TEST_ROOT, 'servers', 'minecraft', SLUG);
}

function readManifest(): Record<string, unknown> {
	return JSON.parse(readFileSync(join(shardRoot(), 'shard.json'), 'utf8'));
}

function readEnv(): string {
	return readFileSync(join(shardRoot(), '.env'), 'utf8');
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

	const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: PROJECT_ROOT });
	if (build.exitCode !== 0) {
		throw new Error(`Build failed: ${build.stderr.toString()}`);
	}

	const seed = Bun.spawnSync(['bun', 'run', 'setup:dev'], {
		cwd: PROJECT_ROOT,
		env: { ...process.env, WORLDWEAVER_ROOT: TEST_ROOT }
	});
	if (seed.exitCode !== 0) {
		throw new Error(`Setup script failed: ${seed.stderr.toString()}`);
	}

	// Seed a Modrinth shard directly on disk (the UI create flow is covered by
	// other integration tests; the toggle action only needs a valid manifest).
	const id = '11111111-2222-4333-8444-555555555555';
	mkdirSync(join(shardRoot(), 'data', 'mods'), { recursive: true });
	mkdirSync(join(shardRoot(), 'backups'), { recursive: true });
	writeFileSync(join(shardRoot(), 'data', 'mods', 'foo-1.2.3.jar'), 'fake jar');
	writeFileSync(join(shardRoot(), 'data', 'mods', 'bar-4.5.6.jar'), 'fake jar');
	writeFileSync(
		join(shardRoot(), 'shard.json'),
		JSON.stringify(
			{
				schemaVersion: 1,
				id,
				slug: SLUG,
				displayName: 'Mod Toggle Test',
				driver: 'minecraft.modrinth',
				createdAt: '2025-01-01T00:00:00Z',
				runtime: {
					projectName: `ww-${id}`,
					containerName: `ww-${id}`,
					autoRestart: false,
					image: 'itzg/minecraft-server:latest',
					resources: { memoryMb: 2048, cpuLimit: 2, pidsLimit: 512 },
					ports: [{ name: 'game', hostPort: 25580, containerPort: 25565, protocol: 'tcp' }]
				},
				game: {
					version: '1.21.1',
					modpackProjectId: 'abc123',
					modpackVersionId: 'ver-xyz',
					loader: 'fabric',
					onlineMode: true,
					whitelistEnabled: false
				}
			},
			null,
			2
		)
	);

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
	server.stderr.on('data', (d) => console.log('Server stderr:', d.toString()));

	await waitForServer(`${baseUrl}/health`);
}, 60000);

afterAll(() => {
	try {
		server.kill('SIGTERM');
	} catch {}
	rmSync(TEST_ROOT, { recursive: true, force: true });
	rmSync(FAKE_DOCKER_DIR, { recursive: true, force: true });
	rmSync(FAKE_STATE_DIR, { recursive: true, force: true });
});

describe('mod toggles', () => {
	let session: string;
	let shardId: string;

	it('login and load the shard page', async () => {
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
		expect(login.status).toBe(200);
		session = login.headers.get('set-cookie')?.match(/session=([^;]+)/)?.[1];
		expect(session).toBeTruthy();

		shardId = (readManifest().id as string);
		const page = await fetch(`${baseUrl}/shards/${shardId}/settings`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain('Mods');
		expect(html).toContain('foo-1.2.3.jar');
		expect(html).toContain('bar-4.5.6.jar');
	});

	it('disables a mod: renames the jar, records it, renders env', async () => {
		const res = await fetch(`${baseUrl}/shards/${shardId}?/toggleMod`, {
			method: 'POST',
			headers: {
				Cookie: `session=${session}`,
				Origin: baseUrl,
				'Content-Type': 'application/x-www-form-urlencoded',
				Accept: 'text/html'
			},
			body: new URLSearchParams({ filename: 'foo-1.2.3.jar' })
		});
		expect(res.status).toBe(200);

		const modsDir = join(shardRoot(), 'data', 'mods');
		expect(existsSync(join(modsDir, 'foo-1.2.3.jar'))).toBe(false);
		expect(existsSync(join(modsDir, 'foo-1.2.3.jar.disabled'))).toBe(true);
		expect(existsSync(join(modsDir, 'bar-4.5.6.jar'))).toBe(true);

		expect(readManifest().game.disabledMods).toEqual(['mods/foo-1.2.3.jar']);
		expect(readEnv()).toContain('MODRINTH_IGNORE_MISSING_FILES=mods/foo-1.2.3.jar');
	});

	it('re-enables a mod: restores the jar, clears the entry', async () => {
		const res = await fetch(`${baseUrl}/shards/${shardId}?/toggleMod`, {
			method: 'POST',
			headers: {
				Cookie: `session=${session}`,
				Origin: baseUrl,
				'Content-Type': 'application/x-www-form-urlencoded',
				Accept: 'text/html'
			},
			body: new URLSearchParams({ filename: 'foo-1.2.3.jar' })
		});
		expect(res.status).toBe(200);

		const modsDir = join(shardRoot(), 'data', 'mods');
		expect(existsSync(join(modsDir, 'foo-1.2.3.jar'))).toBe(true);
		expect(existsSync(join(modsDir, 'foo-1.2.3.jar.disabled'))).toBe(false);

		expect(readManifest().game.disabledMods).toEqual([]);
		expect(readEnv()).not.toContain('MODRINTH_IGNORE_MISSING_FILES');
	});

	it('toggles CurseForge mods and persists its missing-file exclusion', async () => {
		const manifest = readManifest();
		manifest.driver = 'minecraft.curseforge';
		manifest.game.curseforgeSlug = 'test-pack';
		writeFileSync(join(shardRoot(), 'shard.json'), JSON.stringify(manifest));

		const settings = await fetch(`${baseUrl}/shards/${shardId}/settings`, { headers: { Cookie: `session=${session}` } });
		const html = await settings.text();
		expect(html).toContain('foo-1.2.3.jar');
		expect(html).not.toContain('Update Modpack');

		const toggle = () => fetch(`${baseUrl}/shards/${shardId}?/toggleMod`, {
			method: 'POST',
			headers: { Cookie: `session=${session}`, Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ filename: 'foo-1.2.3.jar' })
		});
		expect((await toggle()).status).toBe(200);
		expect(existsSync(join(shardRoot(), 'data/mods/foo-1.2.3.jar.disabled'))).toBe(true);
		expect(readManifest().game.disabledMods).toEqual(['mods/foo-1.2.3.jar']);
		expect(readEnv()).toContain('CF_IGNORE_MISSING_FILES=mods/foo-1.2.3.jar');
		expect((await toggle()).status).toBe(200);
		expect(existsSync(join(shardRoot(), 'data/mods/foo-1.2.3.jar'))).toBe(true);
		expect(readManifest().game.disabledMods).toEqual([]);
		expect(readEnv()).not.toContain('CF_IGNORE_MISSING_FILES');
	});

	it('rejects invalid filenames', async () => {
		for (const bad of ['../escape.jar', 'noextension', 'a/b.jar']) {
			const res = await fetch(`${baseUrl}/shards/${shardId}?/toggleMod`, {
				method: 'POST',
				headers: {
					Cookie: `session=${session}`,
					Origin: baseUrl,
					'Content-Type': 'application/x-www-form-urlencoded',
					Accept: 'text/html'
				},
				body: new URLSearchParams({ filename: bad })
			});
			expect(res.status).toBe(400);
		}
	});
});
