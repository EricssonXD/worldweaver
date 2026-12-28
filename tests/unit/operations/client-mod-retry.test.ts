import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_CLIENT_MOD_RETRIES, containerLogReader, containerOutcomeWaiter, startWithClientModRetry } from '../../../src/lib/server/operations/client-mod-retry';
import { readManifest, writeManifest } from '../../../src/lib/server/adapters/filesystem/manifest-repo';
import { generateCompose } from '../../../src/lib/server/adapters/compose/write-shard';
import { ModrinthDriver } from '../../../src/lib/server/drivers/minecraft-modrinth';
import { assertExtraModsReady, installExtraMod } from '../../../src/lib/server/adapters/filesystem/extra-mods';
import { modJar } from '../../helpers/mod-jar';

const ROOT = `/tmp/worldweaver-test-client-retry-${process.pid}`;
const MODS = join(ROOT, 'data', 'mods');

const crashLog = (jar: string) =>
	`net.minecraftforge.fml.LoadingFailedException: Loading errors encountered: [\n\tFramework has failed to load correctly\n\t\tjava.lang.NoClassDefFoundError: net/minecraft/client/gui/Toast\n]\n\tat a.B.c(B.java:1) ~[${jar}%231!/:1.0]\n`;

function fakeRuntime() {
	const calls: string[] = [];
	return { calls, up: async () => { calls.push('up'); }, down: async () => { calls.push('down'); } };
}

function setup(jars: string[]) {
	process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'legacy';
	const manifest = ModrinthDriver.createManifest(ModrinthDriver.parseCreateInput({
		displayName: 'Pack', slug: 'pack', modpackProjectId: 'abc', modpackVersionId: 'ver', minecraftVersion: '1.20.1', port: 25570
	}), { shardRoot: ROOT });
	writeManifest(ROOT, manifest);
	mkdirSync(MODS, { recursive: true });
	for (const jar of jars) writeFileSync(join(MODS, jar), 'jar');
	generateCompose(ROOT, manifest, ModrinthDriver);
	return manifest;
}

beforeEach(() => rmSync(ROOT, { recursive: true, force: true }));
afterEach(() => { rmSync(ROOT, { recursive: true, force: true }); delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT; });

describe('startWithClientModRetry', () => {
	it('excludes one jar per failed start, persists them, and succeeds', async () => {
		setup(['controllable-1.jar', 'renderjs-2.jar', 'fine-3.jar']);
		const runtime = fakeRuntime();
		const logs = [crashLog('controllable-1.jar'), crashLog('renderjs-2.jar')];
		const stages: string[] = [];
		let starts = 0;
		const { manifest } = await startWithClientModRetry({
			shardRoot: ROOT, driver: ModrinthDriver, runtime,
			waitOutcome: async () => (++starts <= 2 ? 'exited' : 'ready'),
			readLog: async () => logs.shift()!,
			onStage: (text) => stages.push(text)
		});

		expect(runtime.calls).toEqual(['up', 'down', 'up', 'down', 'up']);
		expect(stages).toEqual(['Excluding client-only mod controllable-1.jar (attempt 1/10)', 'Excluding client-only mod renderjs-2.jar (attempt 2/10)']);
		expect(manifest.game.excludedClientMods).toEqual(['controllable-1.jar', 'renderjs-2.jar']);
		expect(readManifest(ROOT)!.game.excludedClientMods).toEqual(['controllable-1.jar', 'renderjs-2.jar']);
		const env = readFileSync(join(ROOT, '.env'), 'utf8');
		expect(env).toContain('MODRINTH_OVERRIDES_EXCLUSIONS=mods/controllable-1.jar,mods/renderjs-2.jar\n');
		expect(env).toContain('MODRINTH_EXCLUDE_FILES=controllable-1.jar,renderjs-2.jar\n');
		expect(existsSync(join(MODS, 'controllable-1.jar'))).toBe(false);
		expect(existsSync(join(MODS, 'renderjs-2.jar'))).toBe(false);
		expect(existsSync(join(MODS, 'fine-3.jar'))).toBe(true);
	});

	it('ranks several candidate jars by client-reference ratio', async () => {
		setup(['lib-1.jar', 'gui-1.jar']);
		const log = crashLog('lib-1.jar') + '\tat a.C.d(C.java:2) ~[gui-1.jar%232!/:1.0]\n';
		let starts = 0;
		const { manifest } = await startWithClientModRetry({
			shardRoot: ROOT, driver: ModrinthDriver, runtime: fakeRuntime(),
			waitOutcome: async () => (++starts === 1 ? 'exited' : 'ready'),
			readLog: async () => log,
			score: (path) => (path.endsWith('gui-1.jar') ? 0.9 : 0.1)
		});
		expect(manifest.game.excludedClientMods).toEqual(['gui-1.jar']);
	});

	it('gives up after the cap with the excluded list and last error', async () => {
		const jars = Array.from({ length: MAX_CLIENT_MOD_RETRIES + 1 }, (_, i) => `mod-${i}.jar`);
		setup(jars);
		let n = 0;
		const failing = startWithClientModRetry({
			shardRoot: ROOT, driver: ModrinthDriver, runtime: fakeRuntime(),
			waitOutcome: async () => 'exited',
			readLog: async () => crashLog(jars[n++])
		});
		await expect(failing).rejects.toThrow(/after 10 retries\. Excluded client-only mods: mod-0\.jar, .*mod-9\.jar\. Last failing mod: mod-10\.jar\. Last log: .*mod-10\.jar/);
		expect(readManifest(ROOT)!.game.excludedClientMods).toHaveLength(MAX_CLIENT_MOD_RETRIES);
	});

	it('keeps today\'s failure (plus the excluded list) for an unrecognised exit', async () => {
		setup(['a-1.jar']);
		const logs = [crashLog('a-1.jar'), 'java.lang.OutOfMemoryError: Java heap space'];
		let starts = 0;
		const failing = startWithClientModRetry({
			shardRoot: ROOT, driver: ModrinthDriver, runtime: fakeRuntime(),
			waitOutcome: async () => { starts++; return 'exited'; },
			readLog: async () => logs.shift()!
		});
		await expect(failing).rejects.toThrow(/exited during startup\. Excluded client-only mods: a-1\.jar\. Last log: java\.lang\.OutOfMemoryError/);
		expect(starts).toBe(2);
	});

	it('returns a timeout without retrying or deleting jars', async () => {
		setup(['a-1.jar']);
		const runtime = fakeRuntime();
		const { outcome } = await startWithClientModRetry({
			shardRoot: ROOT, driver: ModrinthDriver, runtime,
			waitOutcome: async () => 'timeout',
			readLog: async () => crashLog('a-1.jar'),
			declaredClientOnly: () => ['a-1.jar']
		});
		expect(outcome).toBe('timeout');
		expect(runtime.calls).toEqual(['up']);
		expect(existsSync(join(MODS, 'a-1.jar'))).toBe(true);
		expect(readManifest(ROOT)!.game.excludedClientMods).toBeUndefined();
	});

	it('never excludes a jar that is not in mods/ or already excluded', async () => {
		setup(['a-1.jar']);
		await expect(startWithClientModRetry({
			shardRoot: ROOT, driver: ModrinthDriver, runtime: fakeRuntime(),
			waitOutcome: async () => 'exited',
			readLog: async () => crashLog('libraries-only-9.jar')
		})).rejects.toThrow(/exited during startup/);
		expect(readManifest(ROOT)!.game.excludedClientMods).toBeUndefined();
	});
});

describe('excluded client mods vs extra mods', () => {
	it('an extra mod may not reuse an excluded jar name', () => {
		const base = setup([]);
		const manifest = { ...base, game: { ...base.game, excludedClientMods: ['extra.jar'] } };
		const data = join(ROOT, 'data');
		mkdirSync(join(data, 'mods'), { recursive: true });
		writeFileSync(join(data, '.modrinth-modpack-manifest.json'), JSON.stringify({ versionId: 'ver', files: [], dependencies: { minecraft: '1.20.1', 'fabric-loader': '0.15.0' } }));
		assertExtraModsReady(data, manifest); // nothing staged: not tripped
		expect(() => installExtraMod(data, manifest, 'extra.jar', modJar('extra'))).toThrow(/already uses that filename/);
	});
});

describe('metadata pre-pass', () => {
	it('excludes jars that declare client-only in the same restart as the crash culprit', async () => {
		setup(['controllable-1.jar', 'declared-a.jar', 'declared-b.jar', 'fine-3.jar']);
		const runtime = fakeRuntime();
		const stages: string[] = [];
		let starts = 0;
		const { manifest } = await startWithClientModRetry({
			shardRoot: ROOT, driver: ModrinthDriver, runtime,
			waitOutcome: async () => (++starts === 1 ? 'exited' : 'ready'),
			readLog: async () => crashLog('controllable-1.jar'),
			declaredClientOnly: () => ['declared-a.jar', 'declared-b.jar'],
			onStage: (t) => stages.push(t)
		});
		expect(starts).toBe(2);
		expect(manifest.game.excludedClientMods).toEqual(['controllable-1.jar', 'declared-a.jar', 'declared-b.jar']);
		expect(existsSync(join(MODS, 'declared-a.jar'))).toBe(false);
		expect(existsSync(join(MODS, 'fine-3.jar'))).toBe(true);
		expect(stages[0]).toContain('controllable-1.jar');
		expect(readFileSync(join(ROOT, '.env'), 'utf8')).toContain('declared-b.jar');
	});
	it('still retries when only metadata names a jar (no recognised crash), and fails when neither does', async () => {
		setup(['declared-a.jar']);
		let starts = 0;
		const { manifest } = await startWithClientModRetry({
			shardRoot: ROOT, driver: ModrinthDriver, runtime: fakeRuntime(),
			waitOutcome: async () => (++starts === 1 ? 'exited' : 'ready'), readLog: async () => 'something else died',
			declaredClientOnly: () => ['declared-a.jar']
		});
		expect(manifest.game.excludedClientMods).toEqual(['declared-a.jar']);
		let failed = '';
		try {
			await startWithClientModRetry({ shardRoot: ROOT, driver: ModrinthDriver, runtime: fakeRuntime(), waitOutcome: async () => 'exited', readLog: async () => 'something else died', declaredClientOnly: () => [] });
		} catch (e) { failed = (e as Error).message; }
		expect(failed).toContain('exited during startup');
	});
});

describe('containerLogReader', () => {
	it('reads only the current run, so an old "Done" line is not mistaken for this start', async () => {
		let opts: any;
		const read = containerLogReader({
			inspect: async () => ({ state: 'running', startedAt: '2026-12-28T10:00:00.5Z' }) as any,
			streamLogs: (_name, _signal, o) => { opts = o; return new Response('loading').body!; }
		}, 'c');
		expect(await read()).toBe('loading');
		expect(opts).toMatchObject({ since: '2026-12-28T10:00:00.5Z', follow: false });
	});
});

describe('containerOutcomeWaiter', () => {
	const manifest = { runtime: { containerName: 'c' } } as any;
	const run = (states: string[], logs: string[]) => {
		let polls = 0, reads = 0;
		const wait = containerOutcomeWaiter({ inspect: async () => ({ state: states[Math.min(polls++, states.length - 1)] }) as any }, manifest, {
			readLog: async () => logs[Math.min(reads++, logs.length - 1)], sleep: async () => {}, timeoutMs: 60_000
		});
		return wait();
	};
	it('is ready only once Minecraft prints Done, not when the container merely runs', async () => {
		expect(await run(['running'], ['installing mods', 'installing mods', '[Server thread/INFO] [minecraft/DedicatedServer]: Done (6.3s)! For help'])).toBe('ready');
	});
	it('reports exited when Forge fails to load even though the container keeps running', async () => {
		expect(await run(['running'], ['loading', 'net.minecraftforge.fml.LoadingFailedException: Loading errors encountered: ['])).toBe('exited');
	});
	it('reports a timeout when Minecraft is still loading at the deadline', async () => {
		const wait = containerOutcomeWaiter({ inspect: async () => ({ state: 'running' }) as any }, manifest, { readLog: async () => 'loading', timeoutMs: 20, sleep: () => Bun.sleep(5) });
		expect(await wait()).toBe('timeout');
	});
	it('reports exited when the container is gone', async () => {
		expect(await run(['created', 'exited'], [''])).toBe('exited');
	});
});
