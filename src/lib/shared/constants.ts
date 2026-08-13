export const WORLDWEAVER_ROOT_DEFAULT = '/srv/worldweaver';

export const SHARD_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,47}$/;

export const PORT_RANGE_DEFAULT_MIN = 25565;
export const PORT_RANGE_DEFAULT_MAX = 26000;

export const MEMORY_MB_MIN = 256;
export const MEMORY_MB_MAX = 65536;
export const DEFAULT_MEMORY_MB = 4096;
export const DEFAULT_MODDED_MEMORY_MB = 8192;
export const DEFAULT_INIT_MEMORY_MB = 2048;
export const DEFAULT_MODDED_INIT_MEMORY_MB = 4096;
export const DIRECT_MINECRAFT_DRIVER_IDS = [
	'minecraft.vanilla',
	'minecraft.paper',
	'minecraft.fabric',
	'minecraft.forge',
	'minecraft.neoforge',
	'minecraft.quilt'
] as const;
export const IMPORT_MINECRAFT_DRIVER_IDS = [...DIRECT_MINECRAFT_DRIVER_IDS, 'minecraft.custom'] as const;
export const MODDED_MINECRAFT_DRIVER_IDS: readonly string[] = [
	'minecraft.modrinth',
	'minecraft.curseforge',
	'minecraft.ftb',
	'minecraft.fabric',
	'minecraft.forge',
	'minecraft.neoforge',
	'minecraft.quilt'
];
export const JAVA_VERSION_OPTIONS = ['auto', '8', '11', '16', '17', '21', '25'] as const;
export type JavaVersion = (typeof JAVA_VERSION_OPTIONS)[number];
export const CPU_LIMIT_MIN = 1;
export const CPU_LIMIT_MAX = 64;
export const PIDS_LIMIT_DEFAULT = 512;

export const DISPLAY_NAME_MIN = 1;
export const DISPLAY_NAME_MAX = 64;

export const SESSION_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
export const SESSION_LAST_SEEN_INTERVAL_MS = 15 * 60 * 1000; // 15 min

export const LOGIN_RATE_LIMIT_ATTEMPTS = 5;
export const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 min

export const SETUP_TOKEN_BYTES = 32;
export const SESSION_TOKEN_BYTES = 32;

export const ARGON2_MEMORY_COST = 65536; // KiB
export const ARGON2_TIME_COST = 3;
