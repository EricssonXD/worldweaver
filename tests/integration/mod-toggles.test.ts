// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { buildAndSeed, startServer } from '../helpers/prod-server';
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';

const PROJECT_ROOT = resolve(import.meta.dir, '../..');
const TEST_ROOT = '/tmp/worldweaver-mod-toggles-test';
const FAKE_DOCKER_DIR = '/tmp/worldweaver-mod-toggles-bin';
const FAKE_STATE_DIR = '/tmp/worldweaver-mod-toggles-state';

const SLUG = 'mod-toggle-test';

let server: Awaited<ReturnType<typeof startServer>>;
let baseUrl: string;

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

	buildAndSeed(TEST_ROOT);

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

	server = await startServer(TEST_ROOT, { PATH: `${FAKE_DOCKER_DIR}:${process.env.PATH ?? ''}` });
	baseUrl = server.baseUrl;
}, 60000);

afterAll(async () => {
	await server?.stop();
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
		expect(html).toContain('Modify mods');
		expect(html).not.toContain('foo-1.2.3.jar');
		expect(html).not.toContain('bar-4.5.6.jar');
		const deferred = await fetch(`${baseUrl}/shards/${shardId}/settings/mods?installed`, { headers: { Cookie: `session=${session}`, Accept: 'application/json' } });
		expect(deferred.status).toBe(200);
		expect(await deferred.json()).toMatchObject({ mods: [
			{ filename: 'bar-4.5.6.jar', disabled: false },
			{ filename: 'foo-1.2.3.jar', disabled: false }
		] });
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
		const deferred = await fetch(`${baseUrl}/shards/${shardId}/settings/mods?installed`, { headers: { Cookie: `session=${session}`, Accept: 'application/json' } });
		expect((await deferred.json()).mods).toContainEqual({ filename: 'foo-1.2.3.jar', disabled: true });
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
		expect(html).not.toContain('foo-1.2.3.jar');
		expect(html).not.toContain('Update modpack');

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

	it('toggles several mods in one request (staged apply)', async () => {
		const post = (body: URLSearchParams) => fetch(`${baseUrl}/shards/${shardId}?/toggleMod`, {
			method: 'POST',
			headers: { Cookie: `session=${session}`, Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
			body
		});
		const both = new URLSearchParams([['filename', 'foo-1.2.3.jar'], ['filename', 'bar-4.5.6.jar']]);

		const disable = await post(both);
		expect(disable.status).toBe(200);
		expect(await disable.json()).toMatchObject({ type: 'success' });
		const modsDir = join(shardRoot(), 'data', 'mods');
		expect(existsSync(join(modsDir, 'foo-1.2.3.jar.disabled'))).toBe(true);
		expect(existsSync(join(modsDir, 'bar-4.5.6.jar.disabled'))).toBe(true);
		expect(readManifest().game.disabledMods).toEqual(['mods/foo-1.2.3.jar', 'mods/bar-4.5.6.jar']);
		expect(readEnv()).toContain('mods/foo-1.2.3.jar,mods/bar-4.5.6.jar');

		// One bad name rejects the whole batch before anything moves.
		const bad = await post(new URLSearchParams([['filename', 'foo-1.2.3.jar'], ['filename', '../x.jar']]));
		expect(await bad.json()).toMatchObject({ type: 'failure', status: 400 });
		expect(readManifest().game.disabledMods).toEqual(['mods/foo-1.2.3.jar', 'mods/bar-4.5.6.jar']);

		expect((await post(both)).status).toBe(200);
		expect(existsSync(join(modsDir, 'foo-1.2.3.jar'))).toBe(true);
		expect(existsSync(join(modsDir, 'bar-4.5.6.jar'))).toBe(true);
		expect(readManifest().game.disabledMods).toEqual([]);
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
