import { WorldweaverError } from '$lib/server/core/errors';

/**
 * Options for selecting a free port.
 */
export interface SelectPortOptions {
	/** Start of the port range (inclusive) */
	rangeStart: number;
	/** End of the port range (inclusive) */
	rangeEnd: number;
	/** Ports already in use by other shards or Docker */
	usedPorts: number[];
	/** Ports reserved for the panel or other system services */
	reservedPorts?: number[];
}

/**
 * Select the lowest free port in a range, skipping used and reserved ports.
 *
 * ponytail: O(n) linear scan; add a reservation table or index if shard
 * count makes this measurable.
 *
 * @returns The selected port number
 * @throws WorldweaverError with PORT_UNAVAILABLE if no port is free
 */
export function selectFreePort(options: SelectPortOptions): number {
	const { rangeStart, rangeEnd, usedPorts, reservedPorts = [] } = options;

	// Validate range
	if (rangeStart < 1 || rangeEnd > 65535 || rangeStart > rangeEnd) {
		throw new WorldweaverError(
			'VALIDATION_FAILED',
			`Invalid port range: ${rangeStart}-${rangeEnd}. Ports must be 1-65535 and start <= end.`
		);
	}

	const blocked = new Set([...usedPorts, ...reservedPorts]);

	for (let port = rangeStart; port <= rangeEnd; port++) {
		if (!blocked.has(port)) {
			return port;
		}
	}

	throw new WorldweaverError(
		'PORT_UNAVAILABLE',
		`No free port available in range ${rangeStart}-${rangeEnd}`
	);
}
