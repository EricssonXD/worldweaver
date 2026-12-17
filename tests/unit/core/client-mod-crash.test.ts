import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { findClientCrashJar, findClientCrashJars, isSafeExcludedJar } from '../../../src/lib/server/core/client-mod-crash';

const REAL = readFileSync(new URL('../../fixtures/forge-client-crash.log', import.meta.url), 'utf8');

const crash = (error: string, frames: string[]) =>
	`net.minecraftforge.fml.LoadingFailedException: Loading errors encountered: [\n\tX has failed to load correctly\n\t\tjava.lang.${error}\n]\n${frames.map((f) => `\tat ${f}`).join('\n')}\n`;

describe('findClientCrashJar', () => {
	it('names the mod jar from the real Forge log', () => {
		expect(findClientCrashJar(REAL)).toBe('controllable-forge-1.20.1-0.21.9.jar');
		expect(findClientCrashJars(REAL)).toEqual(['controllable-forge-1.20.1-0.21.9.jar', 'framework-forge-1.20.1-0.7.7.jar']);
	});

	it('handles a cascade: the next run blames a different jar', () => {
		const log = crash('ClassNotFoundException: com.mojang.blaze3d.platform.Window', ['com.x.renderjs.Boot.<clinit>(Boot.java:9) ~[renderjs-1.20.1-2.0.jar#12!/:2.0] {}']);
		expect(findClientCrashJar(log)).toBe('renderjs-1.20.1-2.0.jar');
	});

	it('uses only the last error when the log has several runs', () => {
		const first = crash('NoClassDefFoundError: net/minecraft/client/Minecraft', ['a.A.f(A.java:1) ~[old-1.0.jar%231!/:1]']);
		const second = crash('NoClassDefFoundError: com/mojang/realmsclient/Foo', ['b.B.f(B.java:1) ~[new-1.0.jar%232!/:1]']);
		expect(findClientCrashJar(first + second)).toBe('new-1.0.jar');
	});

	it('returns null for a non-client crash', () => {
		expect(findClientCrashJar(crash('NoClassDefFoundError: org/apache/commons/Missing', ['a.A.f(A.java:1) ~[some-mod-1.0.jar%231!/:1]']))).toBeNull();
		expect(findClientCrashJar('java.lang.OutOfMemoryError: Java heap space')).toBeNull();
	});

	it('returns null when only loader/game jars are in the trace', () => {
		const log = crash('NoClassDefFoundError: net/minecraft/client/Minecraft', [
			'net.minecraftforge.fml.ModLoader.x(ModLoader.java:1) ~[fmlcore-1.20.1-47.2.0.jar%231!/:?]',
			'a.B.c(B.java:1) ~[forge-1.20.1-47.2.0-universal.jar%232!/:?]',
			'a.B.d(B.java:1) ~[minecraft-1.20.1-server-extra.jar%233!/:?]'
		]);
		expect(findClientCrashJar(log)).toBeNull();
	});

	it('needs a loading failure marker', () => {
		expect(findClientCrashJar('java.lang.NoClassDefFoundError: net/minecraft/client/Minecraft\n\tat a.B.c(B.java:1) ~[m-1.0.jar%231!/:?]\n')).toBeNull();
	});
});

describe('isSafeExcludedJar', () => {
	it.each(['a,b.jar', 'a b.jar', "a'b.jar", 'a"b.jar', 'a*.jar', '../a.jar', 'a.zip', 'a$b.jar'])('rejects %s', (name) => expect(isSafeExcludedJar(name)).toBe(false));
	it('accepts a normal jar name', () => expect(isSafeExcludedJar('controllable-forge-1.20.1-0.21.9.jar')).toBe(true));
});

describe('findClientCrashJar on a log captured from the real Sunlit Cobblemon crash', () => {
	it('blames controllable, whose frame precedes the LoadingFailedException summary', () => {
		const log = readFileSync(new URL('../../fixtures/forge-client-crash-captured.log', import.meta.url), 'utf8');
		expect(findClientCrashJar(log)).toBe('controllable-forge-1.20.1-0.21.9.jar');
	});
});
