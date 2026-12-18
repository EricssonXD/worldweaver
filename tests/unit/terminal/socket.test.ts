import { describe, expect, it } from 'bun:test';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const socketPath = join(mkdtempSync(join(tmpdir(), 'worldweaver-docker-')), 'docker.sock');
process.env.DOCKER_SOCKET_PATH = socketPath;
const { attachDockerContainer, isDockerContainerRunning, limitTerminalHistory, parseDockerAttachHeaders, sessionHashFromCookies } = await import('../../../src/lib/server/terminal/socket');

describe('Docker terminal history', () => {
	it('keeps the newest output within the history cap', () => {
		const history = limitTerminalHistory(`${'old output\n'.repeat(30_000)}latest command output`);
		expect(history.length).toBeLessThanOrEqual(256_000);
		expect(history.endsWith('latest command output')).toBe(true);
	});
});

describe('terminal session cookie', () => {
	it('treats a malformed % escape as no session instead of throwing URIError', () => {
		expect(sessionHashFromCookies('theme=dark; session=%E0%A4%A')).toBeNull();
	});

	it('hashes the decoded session token', () => {
		expect(sessionHashFromCookies('session=a%2Bb')).toBe(sessionHashFromCookies('session=a+b'));
		expect(sessionHashFromCookies('theme=dark')).toBeNull();
	});
});

describe('Docker attach response', () => {
	it('parses the 101 response and preserves bytes after the headers', () => {
		const response = parseDockerAttachHeaders(Buffer.from(
			'HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\n\r\nhello'
		));
		expect(response?.statusCode).toBe(101);
		expect(response?.head.toString()).toBe('hello');
	});

	it('waits for complete headers', () => {
		expect(parseDockerAttachHeaders(Buffer.from('HTTP/1.1 101 UPGRADED\r\n'))).toBeNull();
	});

	it('times out when Docker never completes the attach handshake', async () => {
		const server = createServer(() => {});
		await new Promise<void>((resolve) => server.listen(socketPath, resolve));

		try {
			await expect(attachDockerContainer('test-container', 20)).rejects.toThrow('timed out');
		} finally {
			server.close();
			rmSync(socketPath, { force: true });
		}
	});

	it('forwards output and input through the hijacked socket', async () => {
		let requestText = '';
		const server = createServer((client) => {
			let request = Buffer.alloc(0);
			let responded = false;
			client.on('data', (chunk) => {
				if (responded) return received.resolve(chunk.toString());
				request = Buffer.concat([request, chunk]);
				if (request.indexOf('\r\n\r\n') < 0) return;
				responded = true;
				requestText = request.toString();
				client.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\n\r\nserver-output');
			});
		});
		const received = deferred();
		await new Promise<void>((resolve) => server.listen(socketPath, resolve));

		try {
			const stream = await attachDockerContainer('test-container');
			const output = new Promise<string>((resolve) => stream.once('data', (data) => resolve(data.toString())));
			stream.write('client-input');
			expect(await output).toBe('server-output');
			expect(requestText).toContain('/attach?logs=0&stream=1&stdout=1&stderr=1&stdin=1');
			expect(requestText).not.toContain('logs=1');
			expect(await received.promise).toBe('client-input');
			stream.destroy();
		} finally {
			server.close();
			rmSync(socketPath, { force: true });
		}
	});

	it('closes the wrapper when Docker closes the attach socket', async () => {
		let connections = 0;
		const server = createServer((client) => {
			connections += 1;
			client.once('data', () => {
				client.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\n\r\n');
				setTimeout(() => client.destroy(), 100);
			});
		});
		await new Promise<void>((resolve) => server.listen(socketPath, resolve));

		try {
			const stream = await attachDockerContainer('test-container');
			await new Promise<void>((resolve) => stream.once('close', resolve));
			expect(stream.destroyed).toBe(true);

			const replacement = await attachDockerContainer('test-container');
			expect(connections).toBe(2);
			replacement.destroy();
		} finally {
			server.close();
			rmSync(socketPath, { force: true });
		}
	});

	it('detects running, stopped, and missing containers via Docker inspect', async () => {
		const states: Record<string, { status: number; body: string }> = {
			'running-box': { status: 200, body: JSON.stringify({ State: { Running: true } }) },
			'stopped-box': { status: 200, body: JSON.stringify({ State: { Running: false } }) },
			'missing-box': { status: 404, body: '{"message":"No such container"}' }
		};
		const server = createServer((client) => {
			let head = '';
			client.on('data', (chunk) => {
				head += chunk.toString();
				if (!head.includes('\r\n\r\n')) return;
				const [, name] = /GET \/containers\/([^/]+)\/json/.exec(head) ?? [];
				const res = states[name] ?? { status: 404, body: '' };
				client.end(`HTTP/1.1 ${res.status} OK\r\nContent-Type: application/json\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(res.body)}\r\n\r\n${res.body}`);
			});
		});
		await new Promise<void>((resolve) => server.listen(socketPath, resolve));

		try {
			expect(await isDockerContainerRunning('running-box')).toBe(true);
			expect(await isDockerContainerRunning('stopped-box')).toBe(false);
			expect(await isDockerContainerRunning('missing-box')).toBe(false);
		} finally {
			server.close();
			rmSync(socketPath, { force: true });
		}
	});
});

function deferred() {
	let resolve!: (value: string) => void;
	const promise = new Promise<string>((done) => (resolve = done));
	return { promise, resolve };
}
