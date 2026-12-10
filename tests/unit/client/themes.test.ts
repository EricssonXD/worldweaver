import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { THEMES, getThemeById } from '../../../src/lib/client/themes';

describe('themes', () => {
	test('provides three themes and defaults to Twilight Loom', () => {
		expect(THEMES.map((theme) => theme.id)).toEqual(['cartography', 'twilight', 'field-notes']);
		expect(getThemeById(undefined).id).toBe('twilight');
		expect(getThemeById('invalid').id).toBe('twilight');
		for (const theme of THEMES) expect(getThemeById(theme.id)).toBe(theme);
	});

	test('each theme defines distinct light and dark palettes', () => {
		const css = readFileSync('src/routes/layout.css', 'utf8');
		for (const theme of THEMES) {
			for (const mode of [':not(.dark)', '.dark']) {
				const block = css.split(`:root${mode}[data-theme="${theme.id}"] {`)[1]?.split('\n}')[0];
				expect(block).toBeDefined();
				for (const token of ['background', 'foreground', 'primary', 'sidebar', 'brand']) {
					expect(block).toContain(`--${token}:`);
				}
			}
		}
	});
});
