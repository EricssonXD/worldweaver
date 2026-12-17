import { afterAll, afterEach, describe, expect, it } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clientReferenceRatio, declaresClientOnly, listDeclaredClientOnlyJars } from '../../../src/lib/server/adapters/filesystem/client-mod-scan';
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

describe('declaresClientOnly (own metadata only)', () => {
	const dir = `/tmp/worldweaver-test-declared-${process.pid}`;
	const jar = (name: string, files: Record<string, string>) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, name), makeZip(files)); return join(dir, name); };
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	it('flags a top-level clientSideOnly = true', () => {
		expect(declaresClientOnly(jar('a.jar', { 'META-INF/mods.toml': 'modLoader="javafml"\nclientSideOnly = true\n[[mods]]\nmodId="a"' }))).toBe(true);
		expect(declaresClientOnly(jar('a2.jar', { 'META-INF/mods.toml': '[[mods]]\nmodId="a"\nclientSideOnly=true # note' }))).toBe(true);
	});
	it('ignores comments, dependency side=CLIENT, and displayTest hints (the controllable/appleskin/ftbbackups2 shapes)', () => {
		expect(declaresClientOnly(jar('b.jar', { 'META-INF/mods.toml': '#clientSideOnly=true #optional\n[[mods]]\nmodId="b"' }))).toBe(false);
		expect(declaresClientOnly(jar('c.jar', { 'META-INF/mods.toml': '[[mods]]\nmodId="c"\n[[dependencies.c]]\nmodId="forge"\nside="CLIENT"\nclientSideOnly=true' }))).toBe(false);
		expect(declaresClientOnly(jar('d.jar', { 'META-INF/mods.toml': '[[mods]]\nmodId="d"\ndisplayTest="IGNORE_SERVER_VERSION"\n[[dependencies.d]]\nmodId="x"\nside="BOTH"' }))).toBe(false);
	});
	it('reads NeoForge and Fabric metadata, and survives junk', () => {
		expect(declaresClientOnly(jar('e.jar', { 'META-INF/neoforge.mods.toml': 'clientSideOnly=true' }))).toBe(true);
		expect(declaresClientOnly(jar('f.jar', { 'fabric.mod.json': '{"environment":"client"}' }))).toBe(true);
		expect(declaresClientOnly(jar('g.jar', { 'fabric.mod.json': '{"environment":"*"}' }))).toBe(false);
		expect(declaresClientOnly(jar('h.jar', { 'fabric.mod.json': '{nope' }))).toBe(false);
		writeFileSync(join(dir, 'not-a-zip.jar'), 'garbage');
		expect(declaresClientOnly(join(dir, 'not-a-zip.jar'))).toBe(false);
		expect(declaresClientOnly(join(dir, 'missing.jar'))).toBe(false);
	});
	it('lists only env-safe names that declare client-only', () => {
		const names = listDeclaredClientOnlyJars(dir);
		expect(names).toContain('a.jar');
		expect(names).toContain('f.jar');
		expect(names).not.toContain('b.jar');
		expect(listDeclaredClientOnlyJars('/nonexistent-dir')).toEqual([]);
	});
});
