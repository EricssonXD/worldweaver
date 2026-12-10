import { describe, expect, it } from 'bun:test';
import { splitModFilename } from '../../../src/lib/client/mod-list';

describe('splitModFilename', () => {
	it('splits name and version at the first separator before a digit', () => {
		expect(splitModFilename('fabric-api-0.100.1+1.21.jar')).toEqual({ name: 'fabric api', version: '0.100.1+1.21' });
		expect(splitModFilename('jei-1.20.1-forge-15.2.0.27.jar')).toEqual({ name: 'jei', version: '1.20.1-forge-15.2.0.27' });
		expect(splitModFilename('Xaeros_Minimap_24.2.0_Fabric_1.21.jar')).toEqual({ name: 'Xaeros Minimap', version: '24.2.0_Fabric_1.21' });
		expect(splitModFilename('sodium-v0.5.jar')).toEqual({ name: 'sodium', version: 'v0.5' });
	});

	it('keeps names that start with digits or have no version', () => {
		expect(splitModFilename('3dskinlayers-fabric-1.6.jar')).toEqual({ name: '3dskinlayers fabric', version: '1.6' });
		expect(splitModFilename('noversion.jar')).toEqual({ name: 'noversion', version: '' });
		expect(splitModFilename('-1.0.jar')).toEqual({ name: '-1.0', version: '1.0' });
	});
});
