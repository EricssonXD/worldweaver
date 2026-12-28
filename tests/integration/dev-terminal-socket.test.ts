// @ts-nocheck — integration test, not part of SvelteKit build
// `bun run dev` serves /socket.io/ from the Vite plugin (vite.config.ts), not hooks.server.ts.
import { describe, it, expect, afterAll } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { PROJECT_ROOT, freePort, stopProcess } from '../helpers/prod-server';

const ROOT = '/tmp/worldweaver-test-dev-socket';
let dev;

afterAll(async () => {
	if (dev) await stopProcess(dev);
	rmSync(ROOT, { recursive: true, force: true });
});

describe('dev terminal socket', () => {
	it('initializes the database before handshake auth when /socket.io/ is the first request', async () => {
		rmSync(ROOT, { recursive: true, force: true });
		mkdirSync(ROOT, { recursive: true });
		const port = await freePort();
		// vite itself (what `bun run dev` runs), so stopping it leaves no child behind.
		dev = spawn(process.execPath, ['./node_modules/vite/bin/vite.js', 'dev', '--port', String(port), '--strictPort'], {
			cwd: PROJECT_ROOT,
			// NO_COLOR: with CI set, Vite colours its output and splits the 'Local:' this waits for.
			env: { ...process.env, NO_COLOR: '1', NODE_ENV: 'development', WORLDWEAVER_ROOT: ROOT, WORLDWEAVER_DEV_BEHIND_HTTPS_PROXY: '1', PORT: String(port), WORLDWEAVER_TERMINAL_TRANSPORT: 'pty' },
			stdio: ['ignore', 'pipe', 'pipe']
		});
		const output: string[] = [];
		dev.stderr.on('data', (d) => output.push(d.toString()));
		// Wait for the listener without an HTTP probe: any other request would run initialize() first.
		await new Promise((ok, fail) => {
			const timer = setTimeout(() => fail(new Error(`dev server did not start: ${output.join('')}`)), 60000);
			dev.stdout.on('data', (d) => d.toString().includes('Local:') && (clearTimeout(timer), ok()));
		});
		const res = await fetch(`http://127.0.0.1:${port}/socket.io/?EIO=4&transport=polling`, { headers: { Cookie: 'session=not-a-session' } });
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ code: 4, message: 'Authentication required' }); // the plugin's engine.io answer
		expect(dev.exitCode).toBeNull(); // "no such table: sessions" used to crash the dev server
		const db = new Database(`${ROOT}/worldweaver.db`, { readonly: true });
		expect(db.query("SELECT name FROM sqlite_master WHERE name = 'sessions'").get()).toBeTruthy();
		db.close();
	}, 90000);
});
