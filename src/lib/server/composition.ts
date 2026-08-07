import { DriverRegistry } from './drivers/registry';
import { PaperDriver } from './drivers/minecraft-paper';
import { VanillaDriver } from './drivers/minecraft-vanilla';
import { FabricDriver } from './drivers/minecraft-fabric';
import { ForgeDriver } from './drivers/minecraft-forge';
import { NeoForgeDriver } from './drivers/minecraft-neoforge';
import { QuiltDriver } from './drivers/minecraft-quilt';
import { ModrinthDriver } from './drivers/minecraft-modrinth';
import { CurseForgeDriver, FtbDriver } from './drivers/minecraft-mod-platform';
import { DockerCliRuntime } from './adapters/runtime/docker-cli';
import { createOperationWorker, type OperationWorker } from './operations/worker';
import { createCreateShardHandler } from './operations/handlers/create-shard';
import { createDeleteShardHandler } from './operations/handlers/delete-shard';
import { createBackupShardHandler } from './operations/handlers/backup-shard';
import { createRestoreShardHandler } from './operations/handlers/restore-shard';
import { createUpdateShardHandler } from './operations/handlers/update-shard';
import { ModrinthCatalog } from './adapters/catalogs/modrinth';
import { CurseForgeCatalog } from './adapters/catalogs/curseforge';
import { FtbCatalog } from './adapters/catalogs/ftb';
import { ModpackIndexCatalog } from './adapters/catalogs/modpack-index';
import { createModpackSearchService, type ModpackSearchService } from './use-cases/modpacks/search';
import type { Catalog, CatalogPlatform } from './contracts/catalog';
import type { Database } from 'bun:sqlite';
import type { OperationKind } from './core/operation';
import type { OperationHandler } from './operations/worker';

export interface AppServices {
	drivers: DriverRegistry;
	worker: OperationWorker;
	catalog: Catalog;
	catalogs: Record<CatalogPlatform, Catalog>;
	modpackSearch: ModpackSearchService;
}

let services: AppServices | null = null;

export function createAppServices(db: Database, root: string): AppServices {
	if (services) return services;

	const driverRegistry = new DriverRegistry();
	driverRegistry.register(PaperDriver);
	driverRegistry.register(VanillaDriver);
	driverRegistry.register(FabricDriver);
	driverRegistry.register(ForgeDriver);
	driverRegistry.register(NeoForgeDriver);
	driverRegistry.register(QuiltDriver);
	driverRegistry.register(ModrinthDriver);
	driverRegistry.register(CurseForgeDriver);
	driverRegistry.register(FtbDriver);

	const runtime = new DockerCliRuntime();
	const catalogs = {
		modrinth: new ModrinthCatalog(),
		curseforge: new CurseForgeCatalog(),
		ftb: new FtbCatalog()
	} satisfies Record<CatalogPlatform, Catalog>;
	const catalog = catalogs.modrinth;
	const modpackSearch = createModpackSearchService({ primary: new ModpackIndexCatalog(), fallbacks: catalogs });

	const handlers = new Map<OperationKind, OperationHandler>();
	handlers.set('CREATE_SHARD', createCreateShardHandler(root, driverRegistry, runtime));
	handlers.set('DELETE_SHARD', createDeleteShardHandler(root, runtime));
	handlers.set('BACKUP', createBackupShardHandler(root, driverRegistry, runtime));
	handlers.set('RESTORE', createRestoreShardHandler(root, runtime));
	handlers.set('UPDATE_SHARD', createUpdateShardHandler(root, driverRegistry, runtime, catalog));

	const worker = createOperationWorker({ db, handlers });
	worker.start();

	services = {
		drivers: driverRegistry,
		worker,
		catalog,
		catalogs,
		modpackSearch
	};

	return services;
}

export function getAppServices(): AppServices {
	if (!services) {
		throw new Error('App services not initialized. Call createAppServices(db, root) first.');
	}
	return services;
}
