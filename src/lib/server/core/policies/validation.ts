import { WorldweaverError } from '../errors';
import {
	SHARD_SLUG_REGEX,
	DISPLAY_NAME_MIN,
	DISPLAY_NAME_MAX,
	MEMORY_MB_MIN,
	MEMORY_MB_MAX,
	DEFAULT_MEMORY_MB,
	DEFAULT_MODDED_MEMORY_MB,
	CPU_LIMIT_MIN,
	CPU_LIMIT_MAX,
	PIDS_LIMIT_DEFAULT,
	PORT_RANGE_DEFAULT_MIN,
	PORT_RANGE_DEFAULT_MAX
} from '$lib/shared/constants';
import type { DriverId, PortMapping, Protocol } from '../shard';

const VALID_DRIVERS: DriverId[] = [
	'minecraft.paper',
	'minecraft.vanilla',
	'minecraft.modrinth',
	'minecraft.curseforge',
	'minecraft.ftb',
	'corekeeper'
];

export function defaultMemoryMb(driver: unknown): number {
	return ['minecraft.modrinth', 'minecraft.curseforge', 'minecraft.ftb'].includes(String(driver))
		? DEFAULT_MODDED_MEMORY_MB
		: DEFAULT_MEMORY_MB;
}

export interface ValidationIssue {
	field: string;
	message: string;
}

export interface ValidationResult<T = unknown> {
	success: boolean;
	value?: T;
	issues: ValidationIssue[];
}

function issue(field: string, message: string): ValidationIssue {
	return { field, message };
}

export function validateSlug(slug: unknown): ValidationResult<string> {
	if (typeof slug !== 'string') {
		return { success: false, issues: [issue('slug', 'Slug must be a string')] };
	}
	if (!SHARD_SLUG_REGEX.test(slug)) {
		return {
			success: false,
			issues: [
				issue(
					'slug',
					'Slug must start with a lowercase letter or digit, contain only lowercase letters, digits, and hyphens, and be 1-48 characters long'
				)
			]
		};
	}
	return { success: true, value: slug, issues: [] };
}

export function validateDisplayName(name: unknown): ValidationResult<string> {
	if (typeof name !== 'string') {
		return { success: false, issues: [issue('displayName', 'Display name must be a string')] };
	}
	const trimmed = name.trim();
	if (trimmed.length < DISPLAY_NAME_MIN || trimmed.length > DISPLAY_NAME_MAX) {
		return {
			success: false,
			issues: [
				issue(
					'displayName',
					`Display name must be between ${DISPLAY_NAME_MIN} and ${DISPLAY_NAME_MAX} characters`
				)
			]
		};
	}
	return { success: true, value: trimmed, issues: [] };
}

export function validateDriver(driver: unknown): ValidationResult<DriverId> {
	if (typeof driver !== 'string') {
		return { success: false, issues: [issue('driver', 'Driver must be a string')] };
	}
	if (!(VALID_DRIVERS as string[]).includes(driver)) {
		return {
			success: false,
			issues: [
				issue('driver', `Unknown driver "${driver}". Valid drivers: ${VALID_DRIVERS.join(', ')}`)
			]
		};
	}
	return { success: true, value: driver as DriverId, issues: [] };
}

export function validateMemoryMb(memory: unknown): ValidationResult<number> {
	const num = typeof memory === 'number' ? memory : Number(memory);
	if (!Number.isFinite(num) || !Number.isInteger(num)) {
		return { success: false, issues: [issue('memoryMb', 'Memory must be a whole number')] };
	}
	if (num < MEMORY_MB_MIN || num > MEMORY_MB_MAX) {
		return {
			success: false,
			issues: [
				issue(
					'memoryMb',
					`Memory must be between ${MEMORY_MB_MIN} and ${MEMORY_MB_MAX} MB`
				)
			]
		};
	}
	return { success: true, value: num, issues: [] };
}

export function validateCpuLimit(cpu: unknown): ValidationResult<number> {
	const num = typeof cpu === 'number' ? cpu : Number(cpu);
	if (!Number.isFinite(num) || !Number.isInteger(num)) {
		return { success: false, issues: [issue('cpuLimit', 'CPU limit must be a whole number')] };
	}
	if (num < CPU_LIMIT_MIN || num > CPU_LIMIT_MAX) {
		return {
			success: false,
			issues: [
				issue('cpuLimit', `CPU limit must be between ${CPU_LIMIT_MIN} and ${CPU_LIMIT_MAX}`)
			]
		};
	}
	return { success: true, value: num, issues: [] };
}

export function validatePort(port: unknown): ValidationResult<number> {
	const num = typeof port === 'number' ? port : Number(port);
	if (!Number.isFinite(num) || !Number.isInteger(num)) {
		return { success: false, issues: [issue('port', 'Port must be a whole number')] };
	}
	if (num < 1 || num > 65535) {
		return { success: false, issues: [issue('port', 'Port must be between 1 and 65535')] };
	}
	return { success: true, value: num, issues: [] };
}

export function validatePortMapping(mapping: unknown): ValidationResult<PortMapping> {
	if (typeof mapping !== 'object' || mapping === null) {
		return { success: false, issues: [issue('portMapping', 'Port mapping must be an object')] };
	}
	const m = mapping as Record<string, unknown>;
	const issues: ValidationIssue[] = [];

	if (typeof m.name !== 'string' || m.name.length === 0) {
		issues.push(issue('name', 'Port mapping name is required'));
	}
	if (typeof m.protocol !== 'string' || !['tcp', 'udp'].includes(m.protocol)) {
		issues.push(issue('protocol', 'Protocol must be "tcp" or "udp"'));
	}

	const hostResult = validatePort(m.hostPort);
	if (!hostResult.success) issues.push(...hostResult.issues.map(i => ({ ...i, field: `hostPort.${i.field}` })));

	const containerResult = validatePort(m.containerPort);
	if (!containerResult.success) issues.push(...containerResult.issues.map(i => ({ ...i, field: `containerPort.${i.field}` })));

	if (issues.length > 0) return { success: false, issues };

	return {
		success: true,
		value: {
			name: m.name as string,
			hostPort: hostResult.value!,
			containerPort: containerResult.value!,
			protocol: m.protocol as Protocol
		},
		issues: []
	};
}

export function validateImageReference(image: string): boolean {
	return (
		typeof image === 'string' &&
		image.length > 0 &&
		image.length <= 256 &&
		!/[<>"|]/.test(image) &&
		!image.includes('://')
	);
}

export function assertPortInRange(
	port: number,
	rangeMin: number,
	rangeMax: number
): ValidationResult<number> {
	if (port < rangeMin || port > rangeMax) {
		return {
			success: false,
			issues: [issue('port', `Port ${port} is outside the configured range (${rangeMin}-${rangeMax})`)]
		};
	}
	return { success: true, value: port, issues: [] };
}

export function collectFirstError(result: ValidationResult): string | null {
	if (result.success) return null;
	return result.issues[0]?.message ?? 'Validation failed';
}

export function throwOnFirstError(result: ValidationResult, fieldPrefix = ''): void {
	if (!result.success) {
		const msg = result.issues[0]?.message ?? 'Validation failed';
		const field = result.issues[0]?.field ? `${fieldPrefix}${result.issues[0].field}` : fieldPrefix;
		throw new WorldweaverError('VALIDATION_FAILED', msg, { field });
	}
}
