import { DriverRegistry } from './drivers/registry';
import { PaperDriver } from './drivers/minecraft-paper';

export interface AppServices {
	drivers: DriverRegistry;
}

let services: AppServices | null = null;

export function createAppServices(): AppServices {
	if (services) return services;

	const driverRegistry = new DriverRegistry();
	driverRegistry.register(new PaperDriver());

	services = {
		drivers: driverRegistry
	};

	return services;
}

export function getAppServices(): AppServices {
	if (!services) {
		return createAppServices();
	}
	return services;
}
