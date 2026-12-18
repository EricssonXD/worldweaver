import { afterEach, describe, expect, it } from 'bun:test';
import { rmSync } from 'node:fs';
import { effectiveTimeZone, isValidTimeZone, readTimeZoneSettings, writeTimeZoneSettings } from '../../../src/lib/server/adapters/filesystem/timezone';

const root = `/tmp/worldweaver-test-timezone-${process.pid}`;
const serverZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('timezone setting', () => {
	it('prefers override, then browser-detected, then the process zone', () => {
		expect(effectiveTimeZone(root)).toBe(serverZone);
		writeTimeZoneSettings(root, { detected: 'Asia/Hong_Kong' });
		expect(effectiveTimeZone(root)).toBe('Asia/Hong_Kong');
		writeTimeZoneSettings(root, { override: 'Europe/Paris' });
		expect(effectiveTimeZone(root)).toBe('Europe/Paris');
		writeTimeZoneSettings(root, { override: null });
		expect(readTimeZoneSettings(root)).toEqual({ override: null, detected: 'Asia/Hong_Kong' });
	});

	it('rejects unknown or YAML-unsafe zones', () => {
		expect(isValidTimeZone('Asia/Hong_Kong')).toBe(true);
		for (const bad of ['', 'Mars/Base', 'UTC\nX: 1', 'a: b', '../etc']) expect(isValidTimeZone(bad)).toBe(false);
		expect(() => writeTimeZoneSettings(root, { override: 'Mars/Base' })).toThrow();
	});
});
