// @ts-nocheck — test helper, not part of SvelteKit build
// Production-build harness shared by route integration tests (AGENTS.md 2.5/2.6).
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { Database } from 'bun:sqlite';

export const PROJECT_ROOT = resolve(import.meta.dir, '../..');

export function buildProduction(): void {
	const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: PROJECT_ROOT, env: { ...process.env, NODE_ENV: 'production' } });
	if (build.exitCode !== 0) throw new Error(`Build failed: ${build.stderr.toString()}`);
}

/** Build + seed the owner (admin/admin) into `root`. NODE_ENV=test would build a dev bundle. */
export function buildAndSeed(root: string): void {
	buildProduction();
	const seed = Bun.spawnSync(['bun', 'run', 'setup:dev'], { cwd: PROJECT_ROOT, env: { ...process.env, WORLDWEAVER_ROOT: root } });
	if (seed.exitCode !== 0) throw new Error(`Setup script failed: ${seed.stderr.toString()}`);
}

/** Put an executable `docker` shell script first on PATH for the server. */
export function writeFakeDocker(binDir: string, script: string): void {
	mkdirSync(binDir, { recursive: true });
	writeFileSync(join(binDir, 'docker'), `#!/bin/sh\n${script}`);
	chmodSync(join(binDir, 'docker'), 0o755);
}

// Safety net: never leave a production server behind if a suite forgets stop() or the runner exits early.
const liveServers = new Set<ReturnType<typeof spawn>>();
process.on('exit', () => { for (const proc of liveServers) proc.kill('SIGKILL'); });

/** SIGTERM (like `docker stop`), SIGKILL after `graceMs`. Resolves to the exit code (0 = graceful) or signal name. */
export async function stopProcess(proc: ReturnType<typeof spawn>, graceMs = 5000): Promise<number | string | null> {
	liveServers.delete(proc);
	if (proc.exitCode === null && proc.signalCode === null) {
		const exited = new Promise((resolve) => proc.once('exit', resolve));
		proc.kill('SIGTERM');
		const timer = setTimeout(() => proc.kill('SIGKILL'), graceMs);
		await exited;
		clearTimeout(timer);
	}
	return proc.exitCode ?? proc.signalCode;
}

/** An OS-assigned free loopback port (fixed random ranges collided with suites and host services). */
export async function freePort(): Promise<number> {
	const probe = createServer();
	await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
	const { port } = probe.address() as { port: number };
	await new Promise((resolve) => probe.close(resolve));
	return port;
}

export async function startServer(root: string, env: Record<string, string> = {}) {
	const port = Number(env.PORT) || await freePort();
	const baseUrl = `http://127.0.0.1:${port}`;
	const proc = spawn(process.execPath, ['./build/index.js'], {
		cwd: PROJECT_ROOT,
		env: { ...process.env, NODE_ENV: 'production', WORLDWEAVER_ROOT: root, WORLDWEAVER_TERMINAL_TRANSPORT: 'legacy', WORLDWEAVER_START_READINESS_TIMEOUT_MS: '500', ORIGIN: baseUrl, PORT: String(port), HOST: '127.0.0.1', ...env },
		stdio: ['ignore', 'ignore', 'pipe']
	});
	liveServers.add(proc);
	const stderr: string[] = [];
	proc.stderr.on('data', (d) => stderr.push(d.toString()));
	for (let attempt = 0; attempt < 80 && proc.exitCode === null; attempt++) {
		try {
			if ((await fetch(`${baseUrl}/health`)).ok) return { baseUrl, proc, stderr, stop: () => stopProcess(proc) };
		} catch {}
		await Bun.sleep(250);
	}
	await stopProcess(proc, 0);
	throw new Error(`server did not start: ${stderr.join('')}`);
}

export async function login(baseUrl: string): Promise<string> {
	const res = await fetch(`${baseUrl}/login`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: baseUrl, Accept: 'application/json' },
		body: 'username=admin&password=admin',
		redirect: 'manual'
	});
	if (res.status !== 200) throw new Error(`login failed: ${res.status}`);
	return res.headers.get('set-cookie')!.match(/session=([^;]+)/)![1];
}

/** POST a SvelteKit form action; `status` is the action's own status (fail/redirect), not the JSON envelope's 200. */
export async function postAction(baseUrl: string, session: string, path: string, body: Record<string, string> = {}) {
	const res = await fetch(`${baseUrl}${path}`, {
		method: 'POST',
		headers: { Cookie: `session=${session}`, Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
		body: new URLSearchParams(body),
		redirect: 'manual'
	});
	const result = await res.json();
	return { status: result.status ?? res.status, type: result.type as string, data: result.data };
}

/** Seed a minimal Modrinth shard manifest on disk; returns its shard root. */
export function seedShard(root: string, id: string, slug: string): string {
	const shardRoot = join(root, 'servers', 'minecraft', slug);
	mkdirSync(join(shardRoot, 'data'), { recursive: true });
	mkdirSync(join(shardRoot, 'backups'), { recursive: true });
	writeFileSync(join(shardRoot, 'shard.json'), JSON.stringify({
		schemaVersion: 1,
		id,
		slug,
		displayName: slug,
		driver: 'minecraft.modrinth',
		createdAt: '2025-01-01T00:00:00Z',
		runtime: {
			projectName: `ww-${id}`,
			containerName: `ww-${id}`,
			autoRestart: false,
			image: 'itzg/minecraft-server:latest',
			resources: { memoryMb: 2048, cpuLimit: 2, pidsLimit: 512 },
			ports: [{ name: 'game', hostPort: 25600 + Math.floor(Math.random() * 300), containerPort: 25565, protocol: 'tcp' }]
		},
		game: { version: '1.21.1', modpackProjectId: 'abc123', modpackVersionId: 'ver-xyz', loader: 'fabric', onlineMode: true, whitelistEnabled: false }
	}, null, 2));
	return shardRoot;
}

export function openDb(root: string): Database {
	return new Database(join(root, 'worldweaver.db'));
}

export async function waitFor<T>(probe: () => T | undefined | null | false, timeoutMs = 15000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const value = probe();
		if (value) return value;
		await Bun.sleep(100);
	}
	throw new Error('timed out waiting for condition');
}
