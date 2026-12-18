import { test, expect } from 'bun:test';
import { createServer } from 'node:net';

 test('mcstatus reads a status reply split across TCP writes', async () => {
	const server = createServer((socket) => {
		socket.once('data', () => {
			const json = JSON.stringify({ forgeData: 'x'.repeat(20000), version: { name: 'test' }, players: { online: 1, max: 10 }, description: 'hello' });
			const varint = (n: number) => { const bytes = []; do { let b = n & 127; n >>>= 7; if (n) b |= 128; bytes.push(b); } while (n); return Buffer.from(bytes); };
			const payload = Buffer.concat([Buffer.from([0]), varint(Buffer.byteLength(json)), Buffer.from(json)]);
			const packet = Buffer.concat([varint(payload.length), payload]);
			socket.write(packet.subarray(0, 100));
			setTimeout(() => socket.end(packet.subarray(100)), 50);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	try {
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('No server address');
		const process = Bun.spawn(['bash', 'mcstatus.sh', `127.0.0.1:${address.port}`], { stdout: 'pipe', stderr: 'pipe' });
		const output = await new Response(process.stdout).text();
		expect(await process.exited).toBe(0);
		expect(output).toContain('ONLINE');
		expect(output).toContain('test');
	} finally { server.close(); }
});
