import { describe, it, expect } from 'bun:test';
import { selectFreePort } from '../../../src/lib/server/adapters/runtime/port-selection';
import { WorldweaverError } from '../../../src/lib/server/core/errors';

describe('selectFreePort', () => {
	it('selects the lowest port in the range when none are used', () => {
		const port = selectFreePort({
			rangeStart: 25565,
			rangeEnd: 26000,
			usedPorts: []
		});
		expect(port).toBe(25565);
	});

	it('skips used ports', () => {
		const port = selectFreePort({
			rangeStart: 25565,
			rangeEnd: 26000,
			usedPorts: [25565, 25566, 25567]
		});
		expect(port).toBe(25568);
	});

	it('skips reserved ports', () => {
		const port = selectFreePort({
			rangeStart: 25565,
			rangeEnd: 26000,
			usedPorts: [],
			reservedPorts: [25565, 25566]
		});
		expect(port).toBe(25567);
	});

	it('combines used and reserved ports', () => {
		const port = selectFreePort({
			rangeStart: 25565,
			rangeEnd: 26000,
			usedPorts: [25565, 25568],
			reservedPorts: [25566, 25567]
		});
		expect(port).toBe(25569);
	});

	it('handles non-sequential gaps', () => {
		const port = selectFreePort({
			rangeStart: 100,
			rangeEnd: 200,
			usedPorts: [100, 101, 105, 110]
		});
		expect(port).toBe(102);
	});

	it('throws when range is exhausted', () => {
		expect(() =>
			selectFreePort({
				rangeStart: 26000,
				rangeEnd: 26000,
				usedPorts: [26000]
			})
		).toThrow(WorldweaverError);
	});

	it('throws PORT_UNAVAILABLE on range exhausted', () => {
		try {
			selectFreePort({
				rangeStart: 100,
				rangeEnd: 100,
				usedPorts: [100]
			});
			expect.unreachable('should have thrown');
		} catch (err) {
			expect(err).toBeInstanceOf(WorldweaverError);
			if (err instanceof WorldweaverError) {
				expect(err.code).toBe('PORT_UNAVAILABLE');
			}
		}
	});

	it('handles a single port range', () => {
		const port = selectFreePort({
			rangeStart: 30000,
			rangeEnd: 30000,
			usedPorts: []
		});
		expect(port).toBe(30000);
	});

	it('handles many used ports', () => {
		const used = Array.from({ length: 100 }, (_, i) => 25565 + i);
		const port = selectFreePort({
			rangeStart: 25565,
			rangeEnd: 26000,
			usedPorts: used
		});
		expect(port).toBe(25665);
	});

	it('validates range bounds', () => {
		expect(() =>
			selectFreePort({
				rangeStart: 0,
				rangeEnd: 65536,
				usedPorts: []
			})
		).toThrow(WorldweaverError);
	});

	it('validates rangeStart <= rangeEnd', () => {
		expect(() =>
			selectFreePort({
				rangeStart: 30000,
				rangeEnd: 20000,
				usedPorts: []
			})
		).toThrow(WorldweaverError);
	});
});
