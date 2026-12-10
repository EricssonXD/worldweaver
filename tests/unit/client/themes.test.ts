import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
	DEFAULT_THEMES,
	THEMES,
	WORLDWEAVER_THEMES,
	applyTheme,
	getThemeById,
	isCustomThemeId,
	resolveActiveThemeId
} from '../../../src/lib/client/themes';

describe('themes', () => {
	test('exposes the three Worldweaver themes plus default modes', () => {
		expect(WORLDWEAVER_THEMES.map((t) => t.id)).toEqual(['cartography', 'twilight', 'field-notes']);
		expect(DEFAULT_THEMES.map((t) => t.id)).toEqual(['system', 'default-light', 'default-dark']);
		expect(THEMES).toHaveLength(6);
	});

	test('maps custom themes to their expected dark or light mode', () => {
		expect(getThemeById('cartography').mode).toBe('dark');
		expect(getThemeById('twilight').mode).toBe('dark');
		expect(getThemeById('field-notes').mode).toBe('light');
		expect(getThemeById('unknown').id).toBe('system');
	});

	test('resolveActiveThemeId prefers valid custom data-theme over mode', () => {
		expect(resolveActiveThemeId('cartography', 'light')).toBe('cartography');
		expect(resolveActiveThemeId('twilight', 'dark')).toBe('twilight');
		expect(resolveActiveThemeId('field-notes', 'system')).toBe('field-notes');
	});

	test('resolveActiveThemeId falls back to default modes when data-theme is empty or unknown', () => {
		expect(resolveActiveThemeId('', 'light')).toBe('default-light');
		expect(resolveActiveThemeId('', 'dark')).toBe('default-dark');
		expect(resolveActiveThemeId('', 'system')).toBe('system');
		expect(resolveActiveThemeId(undefined, undefined)).toBe('system');
		expect(resolveActiveThemeId('nonexistent', 'dark')).toBe('default-dark');
	});

	test('isCustomThemeId validates only registered custom themes', () => {
		expect(isCustomThemeId('cartography')).toBe(true);
		expect(isCustomThemeId('twilight')).toBe(true);
		expect(isCustomThemeId('field-notes')).toBe(true);
		expect(isCustomThemeId('system')).toBe(false);
		expect(isCustomThemeId('')).toBe(false);
		expect(isCustomThemeId(undefined)).toBe(false);
	});

	test('applyTheme sets both data-theme and mode consistently', () => {
		const calls: Array<{ theme?: string; mode?: string }> = [];
		const applier = {
			setTheme: (value: string) => calls.push({ theme: value }),
			setMode: (value: 'light' | 'dark' | 'system') => calls.push({ mode: value })
		};

		applyTheme('cartography', applier);
		expect(calls).toEqual([{ theme: 'cartography' }, { mode: 'dark' }]);

		calls.length = 0;
		applyTheme('field-notes', applier);
		expect(calls).toEqual([{ theme: 'field-notes' }, { mode: 'light' }]);

		calls.length = 0;
		applyTheme('system', applier);
		expect(calls).toEqual([{ theme: '' }, { mode: 'system' }]);
	});

	test('layout.css defines CSS variable blocks for every custom theme', () => {
		const css = readFileSync(resolve(import.meta.dir, '../../../src/routes/layout.css'), 'utf8');
		for (const theme of WORLDWEAVER_THEMES) {
			expect(css).toContain(`:root[data-theme="${theme.dataTheme}"]`);
			expect(css).toContain(`--background: ${theme.swatches.background};`);
			expect(css).toContain(`--card: ${theme.swatches.card};`);
			expect(css).toContain(`--primary: ${theme.swatches.accent};`);
		}
	});
});
