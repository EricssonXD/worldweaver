import { DriverRegistry } from './drivers/registry';

export interface AppServices {
	drivers: DriverRegistry;
}

let services: AppServices | null = null;

export function createAppServices(): AppServices {
	if (services) return services;

	const driverRegistry = new DriverRegistry();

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
