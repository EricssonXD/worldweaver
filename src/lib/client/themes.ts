export type CustomThemeId = 'cartography' | 'twilight' | 'field-notes';
export type DefaultThemeId = 'system' | 'default-light' | 'default-dark';
export type ThemeId = CustomThemeId | DefaultThemeId;

export interface ThemeSwatches {
	background: string;
	card: string;
	accent: string;
}

export interface ThemeDefinition {
	id: ThemeId;
	name: string;
	shortName: string;
	description: string;
	group: 'worldweaver' | 'default';
	mode: 'light' | 'dark' | 'system';
	/** Value stored in mode-watcher's `data-theme` attribute (empty string resets to default tokens). */
	dataTheme: string;
	swatches: ThemeSwatches;
	/** Browser theme-color meta value when this theme is active, or null to follow system light/dark. */
	themeColor: string | null;
}

export const THEMES: readonly ThemeDefinition[] = [
	{
		id: 'cartography',
		name: 'Warm Cartography & Arcane',
		shortName: 'Warm Cartography',
		description: 'Deep espresso parchment with burnished gold accents.',
		group: 'worldweaver',
		mode: 'dark',
		dataTheme: 'cartography',
		swatches: {
			background: '#141210',
			card: '#1D1A17',
			accent: '#E0A138'
		},
		themeColor: '#141210'
	},
	{
		id: 'twilight',
		name: 'Twilight Loom',
		shortName: 'Twilight Loom',
		description: 'Midnight slate with crisp electric indigo highlights.',
		group: 'worldweaver',
		mode: 'dark',
		dataTheme: 'twilight',
		swatches: {
			background: '#0F131A',
			card: '#171D28',
			accent: '#6384FF'
		},
		themeColor: '#0F131A'
	},
	{
		id: 'field-notes',
		name: 'Daylight Field Notes',
		shortName: 'Field Notes',
		description: 'Warm paper and ink with deep forest green accents.',
		group: 'worldweaver',
		mode: 'light',
		dataTheme: 'field-notes',
		swatches: {
			background: '#F6F4EF',
			card: '#FFFFFF',
			accent: '#1E5F4B'
		},
		themeColor: '#F6F4EF'
	},
	{
		id: 'system',
		name: 'System',
		shortName: 'System',
		description: 'Follow your operating system light or dark preference.',
		group: 'default',
		mode: 'system',
		dataTheme: '',
		swatches: {
			background: '#171717',
			card: '#FFFFFF',
			accent: '#2D9D78'
		},
		themeColor: null
	},
	{
		id: 'default-light',
		name: 'Default Light',
		shortName: 'Light',
		description: 'Neutral light surface with crisp dark typography.',
		group: 'default',
		mode: 'light',
		dataTheme: '',
		swatches: {
			background: '#FFFFFF',
			card: '#F5F5F5',
			accent: '#171717'
		},
		themeColor: '#FFFFFF'
	},
	{
		id: 'default-dark',
		name: 'Default Dark',
		shortName: 'Dark',
		description: 'Neutral charcoal surface for low-light rooms.',
		group: 'default',
		mode: 'dark',
		dataTheme: '',
		swatches: {
			background: '#0A0A0A',
			card: '#171717',
			accent: '#E5E5E5'
		},
		themeColor: '#0A0A0A'
	}
] as const;

export const WORLDWEAVER_THEMES = THEMES.filter((t) => t.group === 'worldweaver');
export const DEFAULT_THEMES = THEMES.filter((t) => t.group === 'default');

const CUSTOM_THEME_IDS = new Set<string>(WORLDWEAVER_THEMES.map((t) => t.id));

export function isCustomThemeId(value: string | undefined): value is CustomThemeId {
	return typeof value === 'string' && CUSTOM_THEME_IDS.has(value);
}

export function getThemeById(id: string | undefined): ThemeDefinition {
	return THEMES.find((t) => t.id === id) ?? THEMES[3];
}

export function resolveActiveThemeId(
	currentDataTheme: string | undefined,
	userMode: string | undefined
): ThemeId {
	if (isCustomThemeId(currentDataTheme)) {
		return currentDataTheme;
	}
	if (userMode === 'light') return 'default-light';
	if (userMode === 'dark') return 'default-dark';
	return 'system';
}

export interface ThemeApplier {
	setTheme: (theme: string) => void;
	setMode: (mode: 'light' | 'dark' | 'system') => void;
}

export function applyTheme(id: ThemeId, applier: ThemeApplier): ThemeDefinition {
	const definition = getThemeById(id);
	applier.setTheme(definition.dataTheme);
	applier.setMode(definition.mode);
	return definition;
}
