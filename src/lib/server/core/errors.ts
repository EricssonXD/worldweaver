export type ErrorCode =
	| 'AUTH_REQUIRED'
	| 'AUTH_INVALID_CREDENTIALS'
	| 'AUTH_RATE_LIMITED'
	| 'SETUP_TOKEN_INVALID'
	| 'VALIDATION_FAILED'
	| 'SHARD_NOT_FOUND'
	| 'SHARD_ALREADY_EXISTS'
	| 'SHARD_MANIFEST_INVALID'
	| 'SHARD_BUSY'
	| 'SHARD_STATE_CONFLICT'
	| 'DRIVER_NOT_FOUND'
	| 'PORT_UNAVAILABLE'
	| 'PATH_OUTSIDE_ROOT'
	| 'PATH_SYMLINK_ESCAPE'
	| 'DOCKER_UNAVAILABLE'
	| 'DOCKER_COMMAND_FAILED'
	| 'COMPOSE_POLICY_VIOLATION'
	| 'COMPOSE_VALIDATION_FAILED'
	| 'READINESS_TIMEOUT'
	| 'RCON_UNAVAILABLE'
	| 'BACKUP_FAILED'
	| 'BACKUP_CHECKSUM_MISMATCH'
	| 'RESTORE_FAILED'
	| 'OPERATION_INTERRUPTED'
	| 'CATALOG_UNAVAILABLE'
	| 'CATALOG_RESPONSE_INVALID'
	| 'TRASH_ENTRY_NOT_FOUND'
	| 'TRASH_SLUG_MISMATCH'
	| 'TRASH_ENTRY_SYMLINK'
	| 'TRASH_ENTRY_ACTIVE'
	| 'FILE_NOT_FOUND'
	| 'FILE_IS_DIRECTORY'
	| 'FILE_ALREADY_EXISTS'
	| 'INTERNAL_ERROR';

export class WorldweaverError extends Error {
	constructor(
		public readonly code: ErrorCode,
		message: string,
		public readonly safeDetails?: Record<string, unknown>,
		options?: ErrorOptions
	) {
		super(message, options);
		this.name = 'WorldweaverError';
	}

	toSafe(): { code: ErrorCode; message: string; details?: Record<string, unknown> } {
		return {
			code: this.code,
			message: this.message,
			...(this.safeDetails && Object.keys(this.safeDetails).length > 0
				? { details: this.safeDetails }
				: {})
		};
	}
}
