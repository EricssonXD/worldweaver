// @ts-nocheck — production HTTP integration test
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

const PROJECT_ROOT = resolve(import.meta.dir, '../..');
const TEST_ROOT = `/tmp/worldweaver-import-root-selection-${process.pid}`;
const PORT = 5400 + Math.floor(Math.random() * 200);
const baseUrl = `http://127.0.0.1:${PORT}`;
let server;
let cookie;

async function waitFor(url, predicate = (response) => response.status === 200, attempts = 60) {
	for (let attempt = 0; attempt < attempts; attempt++) {
		try {
			const response = await fetch(url);
			if (await predicate(response)) return;
		} catch {}
		await Bun.sleep(100);
	}
	throw new Error(`Server was not ready: ${url}`);
}

beforeAll(async () => {
	rmSync(TEST_ROOT, { recursive: true, force: true });
	mkdirSync(TEST_ROOT, { recursive: true });
	const build = Bun.spawnSync(['bun', 'run', 'build'], { cwd: PROJECT_ROOT });
	if (build.exitCode !== 0) throw new Error(build.stderr.toString());
	const setup = Bun.spawnSync(['bun', 'run', 'setup:dev'], { cwd: PROJECT_ROOT, env: { ...process.env, WORLDWEAVER_ROOT: TEST_ROOT } });
	if (setup.exitCode !== 0) throw new Error(setup.stderr.toString());
	server = spawn(process.execPath, ['./build/index.js'], {
		cwd: PROJECT_ROOT,
		env: { ...process.env, NODE_ENV: 'test', WORLDWEAVER_TEST_MODE: '1', WORLDWEAVER_ROOT: TEST_ROOT, ORIGIN: baseUrl, HOST: '127.0.0.1', PORT: String(PORT) },
		stdio: 'ignore'
	});
	await waitFor(`${baseUrl}/health`);
	const login = await fetch(`${baseUrl}/login`, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded', Origin: baseUrl, Accept: 'application/json' },
		body: 'username=admin&password=admin'
	});
	expect(login.status).toBe(200);
	cookie = login.headers.get('set-cookie')?.match(/session=([^;]+)/)?.[1];
	expect(cookie).toBeTruthy();
}, 60000);

afterAll(() => {
	try { server?.kill('SIGTERM'); } catch {}
	rmSync(TEST_ROOT, { recursive: true, force: true });
});

describe('production import root selection flow', () => {
	it('uploads, detects ambiguity, selects a root, and re-verifies over HTTP', async () => {
		const sourceRoot = `${TEST_ROOT}/archive-source`;
		mkdirSync(`${sourceRoot}/one/worlds`, { recursive: true });
		mkdirSync(`${sourceRoot}/one/mods`, { recursive: true });
		mkdirSync(`${sourceRoot}/two/worlds`, { recursive: true });
		writeFileSync(`${sourceRoot}/one/worlds/level.dat`, 'one');
		writeFileSync(`${sourceRoot}/one/server.jar`, 'custom-jar');
		writeFileSync(`${sourceRoot}/one/alternate.jar`, 'alternate-jar');
		writeFileSync(`${sourceRoot}/one/mods/nested.jar`, 'nested-jar');
		writeFileSync(`${sourceRoot}/two/worlds/level.dat`, 'two');
		const archive = `${TEST_ROOT}/ambiguous.zip`;
		execFileSync('zip', ['-qr', archive, 'one', 'two'], { cwd: sourceRoot });
		const archiveBytes = readFileSync(archive);
		const headers = { Cookie: `session=${cookie}`, Origin: baseUrl, 'content-type': 'application/json', Accept: 'application/json' };

		const created = await fetch(`${baseUrl}/imports`, { method: 'POST', headers, body: JSON.stringify({ sourceMode: 'browser_upload', expectedSize: archiveBytes.length, sourceStopped: true }) });
		expect(created.status).toBe(201);
		const createdBody = await created.json();
		const id = createdBody.session.id;
		const capability = createdBody.capability;

		const upload = await fetch(`${baseUrl}/imports/${id}/upload`, {
			method: 'PATCH',
			headers: { Authorization: `Bearer ${capability}`, Origin: baseUrl, 'Upload-Offset': '0' },
			body: archiveBytes
		});
		expect(upload.status).toBe(200);
		const finalized = await fetch(`${baseUrl}/imports/${id}/finalize`, { method: 'POST', headers: { Authorization: `Bearer ${capability}`, Origin: baseUrl } });
		expect(finalized.status).toBe(202);

		const detail = async () => fetch(`${baseUrl}/imports/${id}`, { headers: { Cookie: `session=${cookie}`, Origin: baseUrl, Accept: 'application/json' } });
		let session;
		for (let attempt = 0; attempt < 80; attempt++) {
			const response = await detail();
			session = (await response.json()).session;
			if (session.state === 'root_selection_required') break;
			await Bun.sleep(150);
		}
		expect(session.state).toBe('root_selection_required');
		expect(session.rootDetection.candidates).toHaveLength(2);
		expect(session).not.toHaveProperty('stagingPath');
		expect(session).not.toHaveProperty('recoveryMetadata');
		const chooserPage = await fetch(`${baseUrl}/imports/${id}`, { headers: { Cookie: `session=${cookie}`, Origin: baseUrl, Accept: 'text/html' } });
		const chooserHtml = await chooserPage.text();
		expect(chooserPage.status).toBe(200);
		expect(chooserHtml).toContain('Choose the archive root');
		expect(chooserHtml).toContain('type="radio"');
		expect(chooserHtml).not.toContain('Waiting for archive verification');

		const candidate = session.rootDetection.candidates[0];
		const selected = await fetch(`${baseUrl}/imports/${id}`, { method: 'POST', headers, body: JSON.stringify({ action: 'select_root', candidateId: candidate.id, expectedRevision: session.revision, stagedDigest: session.expectedDigest }) });
		expect(selected.status).toBe(202);
		const selectedSession = (await selected.json()).session;
		expect(selectedSession.state).toBe('verifying');
		expect(selectedSession.selectedLayout.rootPath).toBe(candidate.rootPath);

		for (let attempt = 0; attempt < 100; attempt++) {
			const response = await detail();
			session = (await response.json()).session;
			if (session.state === 'ready_to_create') break;
			await Bun.sleep(150);
		}
		expect(session.state).toBe('ready_to_create');
		expect(session.selectedLayout.rootPath).toBe(candidate.rootPath);
		expect(session.detectedInventory.worldRoots).toEqual(['world']);
		expect(session.detectedInventory.suggestions.customServer.value).toBe('server.jar');
		const reviewPage = await fetch(`${baseUrl}/imports/${id}`, { headers: { Cookie: `session=${cookie}`, Origin: baseUrl, Accept: 'text/html' } });
		const reviewHtml = await reviewPage.text();
		expect(reviewHtml).toContain('Review before creating');
		expect(reviewHtml).toContain('Custom JAR file');
		expect(reviewHtml).toContain('aria-label="Custom JAR file"');
		expect(reviewHtml).toContain('server.jar');
		expect(reviewHtml).toContain('alternate.jar');
		expect(reviewHtml).not.toContain('nested.jar');
		expect(reviewHtml).toContain('Java version');
		expect(reviewHtml).toContain('aria-label="Java version"');
		expect(reviewHtml).toContain('Auto (recommended)');
		expect(reviewHtml).not.toMatch(/<input[^>]+id="customServer"/);
		expect(reviewHtml).not.toMatch(/<input[^>]+id="javaVersion"/);
		expect(reviewHtml).not.toContain('Choose a server type');
		expect(reviewHtml).not.toContain('Minecraft version');
		expect(reviewHtml).not.toContain('Modrinth project');

		const reviewed = await fetch(`${baseUrl}/imports/${id}`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ action: 'review', reviewedTarget: { displayName: 'Imported custom', slug: 'imported-custom', driver: 'minecraft.custom', customServer: 'alternate.jar', javaVersion: '21' } })
		});
		expect(reviewed.status).toBe(200);
		const reviewedSession = (await reviewed.json()).session;
		expect(reviewedSession.state).toBe('creating_target');
		expect(reviewedSession.reviewedTargetValues).toMatchObject({ driver: 'minecraft.custom', customServer: 'alternate.jar', javaVersion: '21' });
	}, 30000);
});
