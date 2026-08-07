import type { Database } from 'bun:sqlite';

export interface AuditRow {
	id: number;
	action: string;
	target: string | null;
	details_json: string;
	ip_address: string | null;
	created_at: string;
}

const IMPORT_AUDIT_KEYS = new Set(['shardId', 'operationId', 'code', 'phase', 'state', 'sourceMode', 'rolledBack', 'bytes', 'ownerId']);

function safeAuditDetails(action: string, details: Record<string, unknown>): Record<string, unknown> {
	if (!action.startsWith('shard.import') && !action.startsWith('import.')) return details;
	const safe: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(details)) {
		if (!IMPORT_AUDIT_KEYS.has(key)) continue;
		if (typeof value === 'string' && value.length <= 128) safe[key] = value;
		else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isSafeInteger(value))) safe[key] = value;
	}
	return safe;
}

export function writeAuditEvent(
	db: Database,
	action: string,
	target: string | null,
	details: Record<string, unknown> = {},
	ipAddress: string | null = null
): void {
	const now = new Date().toISOString();
	const safeTarget = action.startsWith('shard.import') || action.startsWith('import.')
		? (target && /^[A-Za-z0-9._-]{1,128}$/.test(target) ? target : null)
		: target;
	db.run(
		'INSERT INTO audit_log (action, target, details_json, ip_address, created_at) VALUES (?, ?, ?, ?, ?)',
		[action, safeTarget, JSON.stringify(safeAuditDetails(action, details)), ipAddress, now]
	);
}

export function getRecentAuditEvents(db: Database, limit = 100): AuditRow[] {
	return db
		.query('SELECT * FROM audit_log ORDER BY created_at DESC LIMIT ?')
		.all(limit) as AuditRow[];
}
