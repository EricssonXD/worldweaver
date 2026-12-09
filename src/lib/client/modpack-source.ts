export type InstallSource = { platform: 'modrinth' | 'curseforge' | 'ftb'; projectId: string; projectSlug: string; url?: string };

export function sourceKey(source: InstallSource): string {
	return `${source.platform}:${source.projectId}`;
}

/**
 * A versions response applies only if it is the newest request and its source is still selected.
 * Compares keys, not objects: a Svelte 5 `$state` proxy is never `===` the raw object it wraps.
 */
export function isCurrentVersionsResponse(
	request: number,
	latestRequest: number,
	source: InstallSource,
	selectedSource: InstallSource | null
): boolean {
	return request === latestRequest && selectedSource !== null && sourceKey(selectedSource) === sourceKey(source);
}
