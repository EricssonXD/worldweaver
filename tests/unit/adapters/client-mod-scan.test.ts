import { afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clientReferenceRatio } from '../../../src/lib/server/adapters/filesystem/client-mod-scan';
import { makeZip } from '../../helpers/zip';

const dir = `/tmp/worldweaver-test-client-scan-${process.pid}`;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function jar(name: string, files: Record<string, string>): string {
	mkdirSync(dir, { recursive: true });
	const path = join(dir, name);
	writeFileSync(path, makeZip(files));
	return path;
}

describe('clientReferenceRatio', () => {
	it('is the share of classes that name client-only packages', () => {
		const path = jar('mixed.jar', {
			'a/A.class': 'xx Lnet/minecraft/client/gui/Toast; xx', 'a/B.class': 'com/mojang/blaze3d/systems/RenderSystem',
			'a/C.class': 'net/minecraft/world/level/Level', 'a/D.class': 'plain', 'META-INF/mods.toml': 'net/minecraft/client/'
		});
		expect(clientReferenceRatio(path)).toBe(0.5);
	});
	it('ranks a client-heavy jar above a server-safe one', () => {
		expect(clientReferenceRatio(jar('c.jar', { 'A.class': 'net/minecraft/client/X' }))).toBeGreaterThan(clientReferenceRatio(jar('s.jar', { 'A.class': 'net/minecraft/server/X' })));
	});
	it('is 0 for missing or malformed files', () => {
		expect(clientReferenceRatio(join(dir, 'nope.jar'))).toBe(0);
		writeFileSync(jar('bad.jar', {}), 'not a zip');
		expect(clientReferenceRatio(join(dir, 'bad.jar'))).toBe(0);
	});
});
