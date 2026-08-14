import { describe, expect, it } from 'bun:test';
import { DEFAULT_HTTPS_SETTINGS, normalizeHttpsSettings } from '../../../src/lib/shared/https-settings';

describe('HTTPS deployment settings', () => {
	it('normalizes a LAN IP configuration', () => {
		expect(normalizeHttpsSettings({
			enabled: true,
			host: '192.168.50.7',
			bind: '192.168.50.7',
			origin: 'https://192.168.50.7:25555/',
			origins: 'https://192.168.50.7:25555, https://localhost:25555'
		})).toEqual({
			enabled: true,
			host: '192.168.50.7',
			bind: '192.168.50.7',
			origin: 'https://192.168.50.7:25555',
			origins: 'https://192.168.50.7:25555,https://localhost:25555'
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

	it('rejects unsafe host, bind, and origin values', () => {
		expect(() => normalizeHttpsSettings({ ...DEFAULT_HTTPS_SETTINGS, enabled: true, host: '192.168.50.7;touch' })).toThrow();
		expect(() => normalizeHttpsSettings({ ...DEFAULT_HTTPS_SETTINGS, bind: '0.0.0.0;touch' })).toThrow();
		expect(() => normalizeHttpsSettings({ ...DEFAULT_HTTPS_SETTINGS, enabled: true, host: '192.168.50.7', bind: '0.0.0.0', origin: 'https://192.168.50.7:25555', origins: 'https://192.168.50.7:25555' })).toThrow('server LAN IPv4 address');
		expect(() => normalizeHttpsSettings({ ...DEFAULT_HTTPS_SETTINGS, origins: 'https://example.com/path' })).toThrow();
	});
});
