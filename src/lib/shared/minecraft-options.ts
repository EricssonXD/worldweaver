export const LATEST_MINECRAFT_VERSION = 'LATEST';

export function minecraftVersionLabel(version: string): string {
	return version === LATEST_MINECRAFT_VERSION ? 'Latest release' : version;
}

export async function fetchMinecraftVersions(fetcher: typeof fetch, current?: string): Promise<{ versions: string[]; error: string | null }> {
	try {
		const response = await fetcher('/shards/new/modrinth/game-versions');
		const body = await response.json() as { versions?: unknown; message?: unknown };
		if (response.ok && Array.isArray(body.versions)) {
			const versions = body.versions.filter((version): version is string => typeof version === 'string');
			return {
				versions: [...new Set([LATEST_MINECRAFT_VERSION, ...(current && current !== LATEST_MINECRAFT_VERSION ? [current] : []), ...versions])],
				error: null
			};
		}
		return { versions: [current || LATEST_MINECRAFT_VERSION], error: typeof body.message === 'string' ? body.message : 'Could not load Minecraft versions' };
	} catch {
		return { versions: [current || LATEST_MINECRAFT_VERSION], error: 'Could not load Minecraft versions' };
	}
}
