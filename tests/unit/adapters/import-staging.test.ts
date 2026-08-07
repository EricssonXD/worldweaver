import { describe, it, expect, afterEach } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stageImportArchive } from '../../../src/lib/server/adapters/import/staging';

const root = `/tmp/worldweaver-import-staging-${process.pid}`;
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('import staging', () => {
	it('streams a regular intake file and returns its exact digest and size', async () => {
		mkdirSync(join(root, 'imports'), { recursive: true });
		const source = join(root, 'imports', 'source.tar.zst');
		const body = Buffer.from('streamed archive fixture');
		writeFileSync(source, body);
		const staged = await stageImportArchive({ root, sourcePath: source, sessionId: 'session-1', reservedBytes: body.length });
		expect(staged.size).toBe(body.length);
		expect(staged.digest).toBe(createHash('sha256').update(body).digest('hex'));
		expect(readFileSync(staged.stagingPath)).toEqual(body);
	});

	it('rejects symlinks and paths outside the intake root', async () => {
		mkdirSync(join(root, 'imports'), { recursive: true });
		const source = join(root, 'outside');
		writeFileSync(source, 'not intake');
		symlinkSync(source, join(root, 'imports', 'link'));
		await expect(stageImportArchive({ root, sourcePath: join(root, 'imports', 'link'), sessionId: 's', reservedBytes: 10 })).rejects.toThrow();
		await expect(stageImportArchive({ root, sourcePath: source, sessionId: 's', reservedBytes: 10 })).rejects.toThrow();
	});

	it('enforces size and reservation limits', async () => {
		mkdirSync(join(root, 'imports'), { recursive: true });
		const source = join(root, 'imports', 'large');
		writeFileSync(source, '12345');
		await expect(stageImportArchive({ root, sourcePath: source, sessionId: 's', reservedBytes: 4 })).rejects.toThrow();
		await expect(stageImportArchive({ root, sourcePath: source, sessionId: 's2', expectedSize: 4, reservedBytes: 5 })).rejects.toThrow();
	});
});
