import { describe, it, expect, afterEach } from 'bun:test';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { inspectImport } from '../../../src/lib/server/use-cases/imports/inspect';

const root = `/tmp/worldweaver-import-inspect-${process.pid}`;
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('import inspection', () => {
	it('rejects an on-disk digest mismatch before archive parsing', async () => {
		mkdirSync(root, { recursive: true });
		const archive = join(root, 'archive.tar.zst');
		writeFileSync(archive, 'fixture');
		await expect(inspectImport({ archivePath: archive, expectedSize: 7, expectedDigest: '0'.repeat(64), diskRoot: root })).rejects.toMatchObject({ code: 'IMPORT_CHECKSUM_MISMATCH' });
	});
});
