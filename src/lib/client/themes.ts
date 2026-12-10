export type ThemeId = 'cartography' | 'twilight' | 'field-notes';

export interface ThemeDefinition {
	id: ThemeId;
	name: string;
	shortName: string;
	description: string;
	swatches: { background: string; card: string; accent: string };
}

export const THEMES: readonly ThemeDefinition[] = [
	{
		id: 'cartography',
		name: 'Warm Cartography & Arcane',
		shortName: 'Warm Cartography',
		description: 'Parchment and ink with burnished gold accents.',
		swatches: { background: '#141210', card: '#1D1A17', accent: '#E0A138' }
	},
	{
		id: 'twilight',
		name: 'Twilight Loom',
		shortName: 'Twilight Loom',
		description: 'Slate surfaces with crisp indigo highlights.',
		swatches: { background: '#0F131A', card: '#171D28', accent: '#6384FF' }
	},
	{
		id: 'field-notes',
		name: 'Daylight Field Notes',
		shortName: 'Field Notes',
		description: 'Paper and ink with forest green accents.',
		swatches: { background: '#F6F4EF', card: '#FFFFFF', accent: '#1E5F4B' }
	}
];

export function getThemeById(id: string | undefined): ThemeDefinition {
	return THEMES.find((theme) => theme.id === id) ?? THEMES[1];
}
