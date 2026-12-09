import { describe, it, expect } from 'bun:test';
import {
	validateSlug,
	validateDisplayName,
	validateDriver,
	validateMemoryMb,
	validateInitMemoryMb,
	defaultMemoryMb,
	defaultInitMemoryMb,
	validateCpuLimit,
	validatePort,
	validatePortMapping,
	collectFirstError,
	validateJavaVersion,
	javaVersionForMinecraft,
	minecraftImage
} from '../../../src/lib/server/core/policies/validation';

describe('validateSlug', () => {
	it('accepts valid slugs', () => {
		expect(validateSlug('my-world').success).toBe(true);
		expect(validateSlug('a').success).toBe(true);
		expect(validateSlug('abc123').success).toBe(true);
		expect(validateSlug('0abc').success).toBe(true);
	});

	it('rejects empty slug', () => {
		const r = validateSlug('');
		expect(r.success).toBe(false);
	});

	it('rejects slug with uppercase', () => {
		expect(validateSlug('My-World').success).toBe(false);
	});

	it('rejects slug with underscore', () => {
		expect(validateSlug('my_world').success).toBe(false);
	});

	it('rejects slug with spaces', () => {
		expect(validateSlug('my world').success).toBe(false);
	});

	it('rejects slug starting with hyphen', () => {
		expect(validateSlug('-my-world').success).toBe(false);
	});

	it('rejects non-string input', () => {
		expect(validateSlug(123).success).toBe(false);
		expect(validateSlug(null).success).toBe(false);
	});
});

describe('validateDisplayName', () => {
	it('accepts valid names', () => {
		expect(validateDisplayName('My Server').success).toBe(true);
		expect(validateDisplayName('A').success).toBe(true);
	});

	it('trims whitespace', () => {
		const r = validateDisplayName('  My Server  ');
		expect(r.success).toBe(true);
		expect(r.value).toBe('My Server');
	});

	it('rejects empty after trim', () => {
		expect(validateDisplayName('  ').success).toBe(false);
	});

	it('rejects non-string', () => {
		expect(validateDisplayName(123).success).toBe(false);
	});
});

describe('validateDriver', () => {
	it('accepts known drivers', () => {
		expect(validateDriver('minecraft.paper').success).toBe(true);
		expect(validateDriver('minecraft.vanilla').success).toBe(true);
		expect(validateDriver('minecraft.custom').success).toBe(true);
		expect(validateDriver('minecraft.modrinth').success).toBe(true);
		expect(validateDriver('corekeeper').success).toBe(true);
	});

	it('rejects unknown driver', () => {
		const r = validateDriver('fabric');
		expect(r.success).toBe(false);
		expect(r.issues[0].message).toContain('Unknown driver');
	});

	it('rejects non-string', () => {
		expect(validateDriver(null).success).toBe(false);
	});
});

describe('Java version selection', () => {
	it('validates auto and supported image versions', () => {
		expect(validateJavaVersion('auto').success).toBe(true);
		expect(validateJavaVersion('21').success).toBe(true);
		expect(validateJavaVersion('22').success).toBe(false);
	});

	it('maps Minecraft compatibility boundaries', () => {
		expect(javaVersionForMinecraft('1.16.5')).toBe('8');
		expect(javaVersionForMinecraft('1.17.1')).toBe('16');
		expect(javaVersionForMinecraft('1.20.4')).toBe('17');
		expect(javaVersionForMinecraft('1.20.5')).toBe('21');
		expect(javaVersionForMinecraft('26.1')).toBe('25');
		expect(javaVersionForMinecraft('LATEST')).toBeNull();
	});

	it('renders an image tag for auto and every manual choice', () => {
		expect(minecraftImage('1.21.1')).toBe('itzg/minecraft-server:java21');
		for (const version of ['8', '11', '16', '17', '21', '25']) {
			expect(minecraftImage('1.21.1', version)).toBe(`itzg/minecraft-server:java${version}`);
		}
		expect(minecraftImage('LATEST')).toBe('itzg/minecraft-server:latest');
		expect(minecraftImage('1.21.1', '17', 'registry.example/minecraft:custom')).toBe('registry.example/minecraft:custom');
	});
});

describe('defaultMemoryMb', () => {
	it('uses 8 GB for modded packs and 4 GB otherwise', () => {
		expect(defaultMemoryMb('minecraft.modrinth')).toBe(8192);
		expect(defaultMemoryMb('minecraft.curseforge')).toBe(8192);
		expect(defaultMemoryMb('minecraft.ftb')).toBe(8192);
		expect(defaultMemoryMb('minecraft.paper')).toBe(4096);
		expect(defaultMemoryMb('corekeeper')).toBe(4096);
	});
});

describe('defaultInitMemoryMb', () => {
	it('uses 4 GB for modded packs and 2 GB otherwise', () => {
		expect(defaultInitMemoryMb('minecraft.modrinth')).toBe(4096);
		expect(defaultInitMemoryMb('minecraft.curseforge')).toBe(4096);
		expect(defaultInitMemoryMb('minecraft.ftb')).toBe(4096);
		expect(defaultInitMemoryMb('minecraft.paper')).toBe(2048);
	});
});

describe('validateMemoryMb', () => {
	it('accepts valid memory', () => {
		expect(validateMemoryMb(1024).success).toBe(true);
		expect(validateMemoryMb(256).success).toBe(true);
		expect(validateMemoryMb(65536).success).toBe(true);
	});

	it('rejects too low', () => {
		expect(validateMemoryMb(64).success).toBe(false);
	});

	it('rejects too high', () => {
		expect(validateMemoryMb(100000).success).toBe(false);
	});

	it('rejects non-integer', () => {
		expect(validateMemoryMb(1024.5).success).toBe(false);
	});
});

describe('validateInitMemoryMb', () => {
	it('accepts an initial value below the maximum', () => {
		expect(validateInitMemoryMb(2048, 4096).success).toBe(true);
	});

	it('rejects an initial value equal to or above the maximum', () => {
		expect(validateInitMemoryMb(4096, 4096).success).toBe(false);
		expect(validateInitMemoryMb(8192, 4096).success).toBe(false);
	});
});

describe('validateCpuLimit', () => {
	it('accepts valid limits', () => {
		expect(validateCpuLimit(2).success).toBe(true);
		expect(validateCpuLimit(64).success).toBe(true);
	});

	it('rejects zero', () => {
		expect(validateCpuLimit(0).success).toBe(false);
	});

	it('rejects negative', () => {
		expect(validateCpuLimit(-1).success).toBe(false);
	});
});

describe('validatePort', () => {
	it('accepts valid ports', () => {
		expect(validatePort(25565).success).toBe(true);
		expect(validatePort(1).success).toBe(true);
		expect(validatePort(65535).success).toBe(true);
	});

	it('rejects out of range', () => {
		expect(validatePort(0).success).toBe(false);
		expect(validatePort(65536).success).toBe(false);
	});

	it('rejects non-integer', () => {
		expect(validatePort(25565.5).success).toBe(false);
	});

	it('validates form input', () => {
		expect(validatePort('25572')).toMatchObject({ success: true, value: 25572 });
		for (const port of [null, '', '0', '65536', '25572.5', 'not-a-port']) {
			expect(validatePort(port).success).toBe(false);
		}
	});
});

describe('validatePortMapping', () => {
	it('accepts valid mapping', () => {
		const r = validatePortMapping({
			name: 'game',
			hostPort: 25565,
			containerPort: 25565,
			protocol: 'tcp'
		});
		expect(r.success).toBe(true);
	});

	it('rejects invalid protocol', () => {
		const r = validatePortMapping({
			name: 'game',
			hostPort: 25565,
			containerPort: 25565,
			protocol: 'quic'
		});
		expect(r.success).toBe(false);
	});

	it('rejects non-object', () => {
		expect(validatePortMapping(null).success).toBe(false);
		expect(validatePortMapping('string').success).toBe(false);
	});
});

describe('collectFirstError', () => {
	it('returns null on success', () => {
		expect(collectFirstError(validateSlug('valid-slug'))).toBeNull();
	});

	it('returns first issue message on failure', () => {
		const msg = collectFirstError(validateSlug('INVALID'));
		expect(msg).toBeTruthy();
		expect(typeof msg).toBe('string');
	});
});
