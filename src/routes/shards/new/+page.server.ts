import { fail, redirect } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { getAppServices } from '$lib/server/composition';
import { resolveMissingModUrls } from '$lib/server/adapters/catalogs/modrinth-missing-mods';
import { createShardUseCase } from '$lib/server/use-cases/shards/create-shard';
import { WorldweaverError } from '$lib/server/core/errors';
import { DEFAULT_INIT_MEMORY_MB, DEFAULT_MEMORY_MB, DEFAULT_MODDED_INIT_MEMORY_MB, DEFAULT_MODDED_MEMORY_MB, DIRECT_MINECRAFT_DRIVER_IDS, MODDED_MINECRAFT_DRIVER_IDS } from '$lib/shared/constants';

const modpackDriverIds = new Set(['minecraft.modrinth', 'minecraft.curseforge', 'minecraft.ftb']);

function driverForPlatform(platform: string): string | null {
	return platform === 'modrinth' ? 'minecraft.modrinth' : platform === 'curseforge' ? 'minecraft.curseforge' : platform === 'ftb' ? 'minecraft.ftb' : null;
}

export async function load({ url }) {
	const services = getAppServices();
	const requestedDriver = url.searchParams.get('driver') ?? '';
	const selectedDriver = (url.searchParams.get('modpackVersionId') || modpackDriverIds.has(requestedDriver)) ? 'minecraft.modpack' : requestedDriver;
	const isModded = selectedDriver === 'minecraft.modpack' || MODDED_MINECRAFT_DRIVER_IDS.includes(selectedDriver);
	return {
		drivers: [
			...services.drivers.getAll().filter((driver) => DIRECT_MINECRAFT_DRIVER_IDS.includes(driver.id as (typeof DIRECT_MINECRAFT_DRIVER_IDS)[number])).map((driver) => ({ id: driver.id, displayName: driver.displayName })),
			{ id: 'minecraft.modpack', displayName: 'Minecraft Modpack' }
		],
		selectedModpack: url.searchParams.get('modpackVersionId')
			? {
					platform: url.searchParams.get('modpackPlatform') ?? '',
					projectId: url.searchParams.get('modpackProjectId') ?? '',
					slug: url.searchParams.get('modpackSlug') ?? '',
					title: url.searchParams.get('modpackTitle') ?? '',
					iconUrl: url.searchParams.get('modpackIconUrl') ?? '',
					versionId: url.searchParams.get('modpackVersionId') ?? '',
					versionNumber: url.searchParams.get('modpackVersionNumber') ?? ''
				}
			: null,
		selectedDriver,
		draft: {
			displayName: url.searchParams.get('displayName') ?? '',
			slug: url.searchParams.get('slug') ?? '',
			minecraftVersion: url.searchParams.get('minecraftVersion') ?? 'LATEST',
			javaVersion: url.searchParams.get('javaVersion') ?? 'auto',
			memoryMb: url.searchParams.get('memoryMb') ?? String(isModded ? DEFAULT_MODDED_MEMORY_MB : DEFAULT_MEMORY_MB),
			initMemoryMb: url.searchParams.get('initMemoryMb') ?? String(isModded ? DEFAULT_MODDED_INIT_MEMORY_MB : DEFAULT_INIT_MEMORY_MB),
			cpuLimit: url.searchParams.get('cpuLimit') ?? '2',
			port: url.searchParams.get('port') ?? '0',
			onlineMode: url.searchParams.get('onlineMode') !== 'off',
			whitelistEnabled: url.searchParams.get('whitelistEnabled') === 'on'
		}
	};
}

export const actions = {
	default: async ({ request }) => {
		const data = await request.formData();
		const requestedDriver = String(data.get('driver') ?? '');
		const modpackPlatform = String(data.get('modpackPlatform') ?? '');
		const driver = requestedDriver === 'minecraft.modpack' ? driverForPlatform(modpackPlatform) ?? '' : requestedDriver;
		const displayName = String(data.get('displayName') ?? '');
		const slug = String(data.get('slug') ?? '');
		const minecraftVersion = String(data.get('minecraftVersion') ?? 'LATEST');
		const javaVersion = String(data.get('javaVersion') ?? 'auto');
		const memoryMb = data.get('memoryMb') ? parseInt(String(data.get('memoryMb'))) : undefined;
		const initMemoryMb = data.get('initMemoryMb') ? parseInt(String(data.get('initMemoryMb'))) : undefined;
		const cpuLimit = data.get('cpuLimit') ? parseInt(String(data.get('cpuLimit'))) : undefined;
		const port = data.get('port') ? parseInt(String(data.get('port'))) : 0;
		const onlineMode = data.get('onlineMode') !== 'off';
		const whitelistEnabled = data.get('whitelistEnabled') === 'on';
		const modpackProjectId = data.get('modpackProjectId') as string | null;
		const modpackVersionId = data.get('modpackVersionId') as string | null;
		const curseforgeSlug = data.get('curseforgeSlug') as string | null;
		const curseforgeProjectId = data.get('curseforgeProjectId') as string | null;
		const curseforgeFileId = data.get('curseforgeFileId') as string | null;
		const ftbModpackId = data.get('ftbModpackId') as string | null;
		const ftbVersionId = data.get('ftbVersionId') as string | null;

		if (!driver || !displayName || !slug) return fail(400, { message: 'Server type, display name, and slug are required' });
		if (requestedDriver === 'minecraft.modpack') {
			const hasExactSelection = modpackPlatform === 'modrinth' ? Boolean(modpackProjectId && modpackVersionId) : modpackPlatform === 'curseforge' ? Boolean(curseforgeProjectId && curseforgeFileId) : modpackPlatform === 'ftb' ? Boolean(ftbModpackId && ftbVersionId) : false;
			if (!hasExactSelection) return fail(400, { message: 'Select a modpack and exact version' });
		}

		try {
			const root = resolveRoot();
			const db = getDatabaseSync(root);
			const services = getAppServices();
			let resolvedMinecraftVersion = minecraftVersion;
			const platform = driver === 'minecraft.modrinth' ? 'modrinth' : driver === 'minecraft.curseforge' ? 'curseforge' : driver === 'minecraft.ftb' ? 'ftb' : null;
			const projectId = platform === 'modrinth' ? modpackProjectId : platform === 'curseforge' ? curseforgeProjectId : platform === 'ftb' ? ftbModpackId : null;
			const versionId = platform === 'modrinth' ? modpackVersionId : platform === 'curseforge' ? curseforgeFileId : platform === 'ftb' ? ftbVersionId : null;
			const mustVerify = platform === 'modrinth' || (platform === 'curseforge' && Boolean(curseforgeProjectId || curseforgeFileId)) || (platform === 'ftb' && Boolean(ftbVersionId));

			if (mustVerify) {
				if (!platform || !projectId || !versionId) return fail(400, { message: 'Select a modpack and exact version' });
				try {
					const version = await services.catalogs[platform].getVersion(versionId, projectId);
					if (version.versionId !== versionId || (version.projectId && version.projectId !== projectId)) {
						return fail(400, { message: 'Selected modpack version does not belong to the selected pack' });
					}
					resolvedMinecraftVersion = version.gameVersions[0] ?? 'LATEST';
				} catch {
					return fail(400, { message: 'Could not verify the selected modpack version — try again' });
				}
			}

			const missingModUrls = platform === 'modrinth' && versionId ? await resolveMissingModUrls(versionId) : [];

			const result = createShardUseCase({
				db,
				root,
				registry: services.drivers,
				input: {
					driver,
					displayName,
					slug,
					minecraftVersion: resolvedMinecraftVersion,
					javaVersion,
					memoryMb,
					initMemoryMb,
					cpuLimit,
					port,
					onlineMode,
					whitelistEnabled,
					modpackProjectId: modpackProjectId ?? undefined,
					modpackVersionId: modpackVersionId ?? undefined,
					curseforgeSlug: curseforgeSlug ?? undefined,
					curseforgeFileId: curseforgeFileId ?? undefined,
					ftbModpackId: ftbModpackId ?? undefined,
					ftbVersionId: ftbVersionId ?? undefined,
					missingModUrls
				}
			});

			redirect(303, `/shards?operation=${result.operationId}`);
		} catch (error) {
			if (error instanceof WorldweaverError) return fail(400, { message: error.message, code: error.code });
			throw error;
		}
	}
};
