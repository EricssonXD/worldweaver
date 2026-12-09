// @ts-nocheck — integration test, not part of SvelteKit build
import { describe, it, expect, beforeAll, afterAll } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';

const PROJECT_ROOT = resolve(import.meta.dir, '../..');
const TEST_ROOT = '/tmp/worldweaver-files-integration';
const PORT = 5298 + Math.floor(Math.random() * 100); // avoid port collisions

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

beforeAll(async () => {
	rmSync(TEST_ROOT, { recursive: true, force: true });
	mkdirSync(TEST_ROOT, { recursive: true });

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

	baseUrl = `http://127.0.0.1:${PORT}`;

	server = spawn(process.execPath, ['./build/index.js'], {
		cwd: PROJECT_ROOT,
		env: {
			...process.env,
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
	try { server.kill('SIGTERM'); } catch {}
	rmSync(TEST_ROOT, { recursive: true, force: true });
});

describe('shard file browser (read-only)', () => {
	let session: string;
	let shardId: string;

	it('login and create a shard', async () => {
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

		const create = await fetch(`${baseUrl}/shards/new`, {
			method: 'POST',
			headers: {
				Cookie: `session=${session}`,
				Origin: baseUrl,
				'Content-Type': 'application/x-www-form-urlencoded',
				Accept: 'text/html'
			},
			body: new URLSearchParams({
				driver: 'minecraft.paper',
				displayName: 'Files Test',
				slug: 'files-test',
				minecraftVersion: '1.21.1',
				javaVersion: 'auto',
				memoryMb: '2048',
				cpuLimit: '2',
				port: '25580',
				onlineMode: 'on'
			}),
			redirect: 'manual'
		});
		expect(create.status).toBe(303);

		// Shard dir is created synchronously; grab the id from the listing.
		const shardsPage = await fetch(`${baseUrl}/shards`, { headers: { Cookie: `session=${session}` } });
		const html = await shardsPage.text();
		shardId = html.match(/href="\/shards\/([0-9a-f-]+)"/)?.[1];
		expect(shardId).toBeTruthy();

		// Seed the data dir: real files, a subdir, a symlink pointing outside.
		const dataDir = join(TEST_ROOT, 'servers', 'minecraft', 'files-test', 'data');
		mkdirSync(join(dataDir, 'world'), { recursive: true });
		writeFileSync(join(dataDir, 'server.properties'), 'motd=Integration Test\n');
		writeFileSync(join(dataDir, 'world', 'level.dat'), Buffer.from([0xff, 0xfe, 0x00, 0x01]));
		symlinkSync('/etc', join(dataDir, 'escape'));
	});

	it('redirects unauthenticated requests to login', async () => {
		const res = await fetch(`${baseUrl}/shards/${shardId}/files`, { redirect: 'manual' });
		expect(res.status).toBe(303);
		expect(res.headers.get('location')).toBe('/login');
	});

	it('lists the data dir root', async () => {
		const res = await fetch(`${baseUrl}/shards/${shardId}/files`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(res.status).toBe(200);
		const html = await res.text();
		expect(html).toContain('server.properties');
		expect(html).toContain('world/');
		expect(html).not.toContain('escape'); // symlinks omitted from listing
	});

	it('provides the shard hierarchy and maintenance surfaces', async () => {
		const overview = await fetch(`${baseUrl}/shards/${shardId}`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(overview.status).toBe(200);
		const overviewHtml = await overview.text();
		expect(overviewHtml).toContain(`href="/shards/${shardId}/files"`);
		expect(overviewHtml).toContain(`href="/shards/${shardId}/backups"`);
		expect(overviewHtml).toContain(`href="/shards/${shardId}/settings"`);
		expect(overviewHtml).toContain('aria-label="Server terminal"');
		expect(overviewHtml.indexOf('Shard health')).toBeLessThan(overviewHtml.indexOf('Terminal'));

		const backups = await fetch(`${baseUrl}/shards/${shardId}/backups`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(backups.status).toBe(200);
		expect(await backups.text()).toContain('Available backups');

		const settings = await fetch(`${baseUrl}/shards/${shardId}/settings`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(settings.status).toBe(200);
		const settingsHtml = await settings.text();
		expect(settingsHtml).toContain('Runtime');
		expect(settingsHtml).toContain('Memory allocation');
		expect(settingsHtml).toContain('Java version');
		expect(settingsHtml).toContain(`action="/shards/${shardId}?/updateJavaVersion"`);
		expect(settingsHtml).toContain('Danger zone');
		expect(settingsHtml).toContain(`action="/shards/${shardId}?/updateMemory"`);
		expect(settingsHtml).toContain('name="initMemoryMb"');

		const updateJava = await fetch(`${baseUrl}/shards/${shardId}?/updateJavaVersion`, {
			method: 'POST',
			headers: {
				Cookie: `session=${session}`,
				Origin: baseUrl,
				'Content-Type': 'application/x-www-form-urlencoded',
				Accept: 'text/html'
			},
			body: new URLSearchParams({ javaVersion: '17' })
		});
		expect(updateJava.status).toBe(200);
		const manifest = JSON.parse(readFileSync(join(TEST_ROOT, 'servers', 'minecraft', 'files-test', 'shard.json'), 'utf8'));
		expect(manifest.runtime.javaVersion).toBe('17');
		expect(manifest.runtime.image).toBe('itzg/minecraft-server:java17');
		expect(readFileSync(join(TEST_ROOT, 'servers', 'minecraft', 'files-test', 'compose.yaml'), 'utf8')).toContain('image: itzg/minecraft-server:java17');
	});

	it('navigates into a subdirectory', async () => {
		const res = await fetch(`${baseUrl}/shards/${shardId}/files?path=world`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(res.status).toBe(200);
		const html = await res.text();
		expect(html).toContain('level.dat');
		expect(html).not.toContain('server.properties');
	});

	it('rejects traversal when listing', async () => {
		const res = await fetch(`${baseUrl}/shards/${shardId}/files?path=../shard.json`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(res.status).toBe(400);
	});

	it('reads a file content preview', async () => {
		const res = await fetch(
			`${baseUrl}/shards/${shardId}/files/content?path=server.properties`,
			{ headers: { Cookie: `session=${session}` } }
		);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.content).toBe('motd=Integration Test\n');
		expect(body.binary).toBe(false);
		expect(body.truncated).toBe(false);
	});

	it('flags binary files', async () => {
		const res = await fetch(
			`${baseUrl}/shards/${shardId}/files/content?path=world/level.dat`,
			{ headers: { Cookie: `session=${session}` } }
		);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.binary).toBe(true);
	});

	it('rejects traversal and absolute paths when reading', async () => {
		for (const bad of ['../shard.json', '/etc/passwd', 'escape/passwd']) {
			const res = await fetch(
				`${baseUrl}/shards/${shardId}/files/content?path=${encodeURIComponent(bad)}`,
				{ headers: { Cookie: `session=${session}` } }
			);
			expect(res.status).toBe(400);
		}
	});

	it('returns 404 for missing files', async () => {
		const res = await fetch(
			`${baseUrl}/shards/${shardId}/files/content?path=nope.txt`,
			{ headers: { Cookie: `session=${session}` } }
		);
		expect(res.status).toBe(404);
	});

	it('returns 404 for unknown shards', async () => {
		const res = await fetch(`${baseUrl}/shards/00000000-0000-0000-0000-000000000000/files`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(res.status).toBe(404);
	});

	it('searches the data dir recursively', async () => {
		const res = await fetch(`${baseUrl}/shards/${shardId}/files?q=properties`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(res.status).toBe(200);
		const html = await res.text();
		expect(html).toContain('server.properties');
		expect(html).toContain('result');

		const none = await fetch(`${baseUrl}/shards/${shardId}/files?q=zzzznope`, {
			headers: { Cookie: `session=${session}` }
		});
		expect((await none.text())).toContain('No files match');

		// Symlinks are never followed or listed
		const symlinkSearch = await fetch(`${baseUrl}/shards/${shardId}/files?q=escape`, {
			headers: { Cookie: `session=${session}` }
		});
		expect((await symlinkSearch.text())).toContain('No files match');
	});

	it('scopes search and navigation to the current directory', async () => {
		const headers = { Cookie: `session=${session}` };
		const res = await fetch(`${baseUrl}/shards/${shardId}/files?path=world&q=level`, { headers });
		expect(res.status).toBe(200);
		const html = await res.text();
		expect(html).toContain('world/level.dat');
		expect(html).toContain('name="path" value="world"');
		expect(html).toContain(`href="/shards/${shardId}/files?path=world" class="hover:underline">Clear search`);

		const outside = await fetch(`${baseUrl}/shards/${shardId}/files?path=world&q=properties`, { headers });
		expect(await outside.text()).toContain('No files match');
		for (const path of ['../', '/etc', 'escape']) {
			const invalid = await fetch(`${baseUrl}/shards/${shardId}/files?path=${encodeURIComponent(path)}&q=passwd`, { headers });
			expect(invalid.status).toBe(400);
		}
	});

	it('renames a file via the form action', async () => {
		const res = await fetch(`${baseUrl}/shards/${shardId}/files?/rename`, {
			method: 'POST',
			headers: {
				Cookie: `session=${session}`,
				Origin: baseUrl,
				'Content-Type': 'application/x-www-form-urlencoded',
				Accept: 'text/html'
			},
			body: new URLSearchParams({ path: '', name: 'server.properties', newName: 'renamed.properties' }),
			redirect: 'manual'
		});
		expect(res.status).toBe(200);

		// Side effect on disk
		const dataDir = join(TEST_ROOT, 'servers', 'minecraft', 'files-test', 'data');
		expect(existsSync(join(dataDir, 'renamed.properties'))).toBe(true);
		expect(existsSync(join(dataDir, 'server.properties'))).toBe(false);

		// Listing reflects the rename
		const page = await fetch(`${baseUrl}/shards/${shardId}/files`, {
			headers: { Cookie: `session=${session}` }
		});
		expect(await page.text()).toContain('renamed.properties');
	});

	it('supports core file mutations and transfers', async () => {
		const headers = { Cookie: `session=${session}`, Origin: baseUrl, Accept: 'text/html' };
		let res = await fetch(`${baseUrl}/shards/${shardId}/files?/createFile`, {
			method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ directory: '', name: 'created.txt' }), redirect: 'manual'
		});
		expect(res.status).toBe(200);

		res = await fetch(`${baseUrl}/shards/${shardId}/files?/edit`, {
			method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ path: 'created.txt', content: 'edited' }), redirect: 'manual'
		});
		expect(res.status).toBe(200);

		res = await fetch(`${baseUrl}/shards/${shardId}/files?/copy`, {
			method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ path: 'created.txt', destination: 'copied.txt' }), redirect: 'manual'
		});
		expect(res.status).toBe(200);

		res = await fetch(`${baseUrl}/shards/${shardId}/files/download?path=copied.txt`, { headers });
		expect(res.status).toBe(200);
		expect(await res.text()).toBe('edited');

		const upload = new FormData();
		upload.set('path', 'uploaded.bin');
		upload.set('file', new File([new Uint8Array([0, 255])], 'uploaded.bin'));
		res = await fetch(`${baseUrl}/shards/${shardId}/files/upload`, { method: 'POST', headers, body: upload });
		expect(res.status).toBe(200);

		res = await fetch(`${baseUrl}/shards/${shardId}/files?/delete`, {
			method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ path: 'copied.txt' }), redirect: 'manual'
		});
		expect(res.status).toBe(200);

		res = await fetch(`${baseUrl}/shards/${shardId}/files?/createDirectory`, {
			method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ path: 'batch' }), redirect: 'manual'
		});
		expect(res.status).toBe(200);

		res = await fetch(`${baseUrl}/shards/${shardId}/files?/copy`, {
			method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams([
				['path', 'created.txt'],
				['path', 'uploaded.bin'],
				['destinationDir', 'batch']
			]), redirect: 'manual'
		});
		expect(res.status).toBe(200);

		res = await fetch(`${baseUrl}/shards/${shardId}/files/download?path=batch%2Fcreated.txt`, { headers });
		expect(res.status).toBe(200);
		expect(await res.text()).toBe('edited');

		res = await fetch(`${baseUrl}/shards/${shardId}/files?/createDirectory`, {
			method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ path: 'moved' }), redirect: 'manual'
		});
		expect(res.status).toBe(200);

		res = await fetch(`${baseUrl}/shards/${shardId}/files?/move`, {
			method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams([
				['path', 'batch/created.txt'],
				['path', 'batch/uploaded.bin'],
				['destinationDir', 'moved']
			]), redirect: 'manual'
		});
		expect(res.status).toBe(200);

		res = await fetch(`${baseUrl}/shards/${shardId}/files?/delete`, {
			method: 'POST', headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams([
				['path', 'moved/created.txt'],
				['path', 'moved/uploaded.bin']
			]), redirect: 'manual'
		});
		expect(res.status).toBe(200);
	});

	it('rejects saving over a file larger than the editor preview without changing it', async () => {
		const dataDir = join(TEST_ROOT, 'servers', 'minecraft', 'files-test', 'data');
		const original = Buffer.alloc(512 * 1024 + 1024, 'x');
		writeFileSync(join(dataDir, 'big.log'), original);
		const preview = await fetch(`${baseUrl}/shards/${shardId}/files/content?path=big.log`, { headers: { Cookie: `session=${session}` } });
		const body = await preview.json();
		expect(body.truncated).toBe(true);

		const res = await fetch(`${baseUrl}/shards/${shardId}/files?/edit`, {
			method: 'POST',
			headers: { Cookie: `session=${session}`, Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html' },
			// Small payload: the guard must use the on-disk size, not the request size (and stay under BODY_SIZE_LIMIT).
			body: new URLSearchParams({ path: 'big.log', content: body.content.slice(0, 16) }),
			redirect: 'manual'
		});
		expect(res.status).toBe(400);
		expect(readFileSync(join(dataDir, 'big.log')).equals(original)).toBe(true);
	});

	it('refuses URL downloads from loopback and private addresses without writing', async () => {
		const dataDir = join(TEST_ROOT, 'servers', 'minecraft', 'files-test', 'data');
		for (const url of [`${baseUrl}/health`, 'http://localhost:1/', 'http://10.0.0.1/x.jar', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/']) {
			const res = await fetch(`${baseUrl}/shards/${shardId}/files/download-from-url`, {
				method: 'POST',
				headers: { Cookie: `session=${session}`, Origin: baseUrl, 'Content-Type': 'application/json' },
				body: JSON.stringify({ url, path: 'fetched.bin' })
			});
			expect(res.status).toBe(400);
			expect((await res.json()).message).toContain('private or local');
			expect(existsSync(join(dataDir, 'fetched.bin'))).toBe(false);
		}
	});

	it('refuses to restore a backup id that traverses outside backups/', async () => {
		// A well-formed backup manifest planted in /data, as a file upload could.
		const dataDir = join(TEST_ROOT, 'servers', 'minecraft', 'files-test', 'data');
		writeFileSync(join(dataDir, 'planted.json'), JSON.stringify({
			schemaVersion: 1, backupId: 'planted', shardId, shardSlug: 'files-test', createdAt: new Date().toISOString(),
			manifestHash: 'a'.repeat(64), archiveSizeBytes: 1, sha256: 'b'.repeat(64), consistencyMethod: 'stopped'
		}));
		for (const backupId of ['../data/planted', '../../files-test/data/planted', '../shard']) {
			const res = await fetch(`${baseUrl}/shards/${shardId}?/restore`, {
				method: 'POST',
				headers: { Cookie: `session=${session}`, Origin: baseUrl, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html' },
				body: new URLSearchParams({ backupId, slug: 'files-test', confirm: 'on' }),
				redirect: 'manual'
			});
			expect(res.status).toBe(400);
			expect(await res.text()).toContain('Backup not found or invalid');
		}
	});

	it('rejects rename attempts that escape the data dir', async () => {
		for (const bad of ['../shard.json', '/etc/passwd', 'escape/passwd']) {
			const res = await fetch(`${baseUrl}/shards/${shardId}/files?/rename`, {
				method: 'POST',
				headers: {
					Cookie: `session=${session}`,
					Origin: baseUrl,
					'Content-Type': 'application/x-www-form-urlencoded',
					Accept: 'text/html'
				},
				body: new URLSearchParams({ path: '', name: 'renamed.properties', newName: bad }),
				redirect: 'manual'
			});
			expect(res.status).toBe(400);
		}
	});
});
