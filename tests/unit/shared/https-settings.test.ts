import { describe, expect, it } from 'bun:test';
import { DEFAULT_HTTPS_SETTINGS, normalizeHttpsSettings } from '../../../src/lib/shared/https-settings';

describe('HTTPS deployment settings', () => {
	it('normalizes a LAN IP configuration to wildcard binding', () => {
		expect(normalizeHttpsSettings({
			enabled: true,
			host: '192.168.50.7',
			bind: '192.168.50.7',
			origin: 'https://192.168.50.7:25555/',
			origins: 'https://192.168.50.7:25555, https://192.168.50.8:25555'
		})).toEqual({
			enabled: true,
			host: '192.168.50.7',
			bind: '0.0.0.0',
			origin: 'https://192.168.50.7:25555',
			origins: 'https://192.168.50.7:25555,https://192.168.50.8:25555'
		});
	});

	it('rejects mismatched HTTPS host and origin', () => {
		expect(() => normalizeHttpsSettings({
			enabled: true,
			host: '192.168.50.7',
			bind: '192.168.50.7',
			origin: 'https://192.168.50.8:25555',
			origins: 'https://192.168.50.8:25555'
		})).toThrow('Canonical origin must be https://192.168.50.7:25555');
	});

	it('rejects unsafe HTTPS origins and accepts legacy bind values', () => {
		expect(normalizeHttpsSettings({ ...DEFAULT_HTTPS_SETTINGS, enabled: true, host: '192.168.50.7', bind: '0.0.0.0;touch', origin: 'https://192.168.50.7:25555', origins: 'https://192.168.50.7:25555' }).bind).toBe('0.0.0.0');
		expect(() => normalizeHttpsSettings({ ...DEFAULT_HTTPS_SETTINGS, enabled: true, host: '192.168.50.7', origin: 'https://192.168.50.7', origins: 'https://192.168.50.7' })).toThrow('Canonical origin must be https://192.168.50.7:25555');
		expect(() => normalizeHttpsSettings({ ...DEFAULT_HTTPS_SETTINGS, enabled: true, host: '192.168.50.7', origin: 'https://192.168.50.7:25555', origins: 'https://192.168.50.7:25555,http://192.168.50.8:25555' })).toThrow('https and port 25555');
	});

	it('keeps valid HTTP origins when HTTPS is disabled', () => {
		expect(normalizeHttpsSettings({ ...DEFAULT_HTTPS_SETTINGS, enabled: false, origin: 'http://127.0.0.1:25555', origins: 'http://127.0.0.1:25555,http://localhost:25555' })).toMatchObject({
			origin: 'http://127.0.0.1:25555',
			origins: 'http://127.0.0.1:25555,http://localhost:25555'
		});
	});

	it('resets stale HTTPS origins when disabling HTTPS', () => {
		expect(normalizeHttpsSettings({ ...DEFAULT_HTTPS_SETTINGS, enabled: false, origin: 'https://192.168.50.7:25555', origins: 'https://192.168.50.7:25555' })).toMatchObject({
			origin: 'http://localhost:25555',
			origins: 'http://localhost:25555',
			bind: '0.0.0.0'
		});
	});
});
