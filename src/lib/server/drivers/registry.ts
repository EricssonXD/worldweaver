import type { ServerDriver } from '$lib/server/contracts/server-driver';
import { WorldweaverError } from '$lib/server/core/errors';

export class DriverRegistry {
	private drivers = new Map<string, ServerDriver>();

	register(driver: ServerDriver): void {
		if (this.drivers.has(driver.id)) {
			throw new Error(`Duplicate driver registration: ${driver.id}`);
		}
		this.drivers.set(driver.id, driver);
	}

	get(id: string): ServerDriver {
		const driver = this.drivers.get(id);
		if (!driver) {
			throw new WorldweaverError('DRIVER_NOT_FOUND', `Driver "${id}" is not registered`);
		}
		return driver;
	}

	getAll(): ServerDriver[] {
		return Array.from(this.drivers.values());
	}

	listIds(): string[] {
		return Array.from(this.drivers.keys());
	}
}
