import { fail, redirect } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { getAppServices } from '$lib/server/composition';
import { createShardUseCase } from '$lib/server/use-cases/shards/create-shard';
import { WorldweaverError } from '$lib/server/core/errors';

export async function load() {
	const services = getAppServices();
	return {
		drivers: services.drivers.getAll().map(d => ({ id: d.id, displayName: d.displayName }))
	};
}

export const actions = {
	default: async ({ request }) => {
		const data = await request.formData();

		const driver = data.get('driver') as string;
		const displayName = data.get('displayName') as string;
		const slug = data.get('slug') as string;
		const minecraftVersion = data.get('minecraftVersion') as string;
		const memoryMb = data.get('memoryMb') ? parseInt(data.get('memoryMb') as string) : undefined;
		const cpuLimit = data.get('cpuLimit') ? parseInt(data.get('cpuLimit') as string) : undefined;
		const port = data.get('port') ? parseInt(data.get('port') as string) : 0;
		const onlineMode = data.get('onlineMode') !== 'off';
		const whitelistEnabled = data.get('whitelistEnabled') === 'on';
		const modpackProjectId = data.get('modpackProjectId') as string | null;
		const modpackVersionId = data.get('modpackVersionId') as string | null;
		const loader = data.get('loader') as string | null;

		if (!driver || !displayName || !slug) {
			return fail(400, { message: 'Driver, display name, and slug are required' });
		}

		try {
			const root = resolveRoot();
			const db = getDatabaseSync(root);
			const services = getAppServices();

			// Modrinth: the modpack version is authoritative — its loader and Minecraft
			// version come from the catalog, never from user-entered or hidden fields.
			let resolvedLoader: string | undefined;
			let resolvedMinecraftVersion = minecraftVersion;
			if (driver === 'minecraft.modrinth') {
				if (!modpackProjectId || !modpackVersionId) {
					return fail(400, { message: 'Select a modpack project and version' });
				}
				let version;
				try {
					version = await services.catalog.getVersion(modpackVersionId);
				} catch {
					return fail(400, { message: 'Could not verify the selected modpack version — try again' });
				}
				if (version.versionId !== modpackVersionId) {
					return fail(400, { message: 'Selected modpack version could not be verified' });
				}
				resolvedLoader = version.loaders.find((l) => ['fabric', 'forge', 'quilt'].includes(l));
				if (!resolvedLoader) {
					return fail(400, { message: 'Selected modpack version has no fabric/forge/quilt loader' });
				}
				resolvedMinecraftVersion = version.gameVersions[0] ?? 'LATEST';
			}

			const result = createShardUseCase({
				db,
				root,
				registry: services.drivers,
				input: {
					driver,
					displayName,
					slug,
					minecraftVersion: resolvedMinecraftVersion,
					memoryMb,
					cpuLimit,
					port,
					onlineMode,
					whitelistEnabled,
					modpackProjectId: modpackProjectId ?? undefined,
					modpackVersionId: modpackVersionId ?? undefined,
					loader: resolvedLoader
				}
			});

			redirect(303, `/shards?operation=${result.operationId}`);
		} catch (err) {
			if (err instanceof WorldweaverError) {
				return fail(400, { message: err.message, code: err.code });
			}
			throw err;
		}
	}
};
