import type { CatalogSearchResult } from './catalog';
import type { PackCompatibility } from '$lib/server/core/extra-mods';

export type ModArtifact = {
	id: string;
	label: string;
	filename: string;
	url: string;
	size: number;
	algorithm: 'sha512' | 'sha1';
	hash: string;
	/** Published as a full release (not beta/alpha). */
	stable?: boolean;
	date?: string;
};

export interface ModCatalog {
	searchMods(query: string, pack: PackCompatibility): Promise<CatalogSearchResult[]>;
	modReleases(project: string, pack: PackCompatibility): Promise<ModArtifact[]>;
	modRelease(project: string, release: string, pack: PackCompatibility): Promise<ModArtifact>;
}
