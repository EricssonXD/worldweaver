import type { Database } from 'bun:sqlite';

export interface AuditRow {
	id: number;
	action: string;
	target: string | null;
	details_json: string;
	ip_address: string | null;
	created_at: string;
}

export function writeAuditEvent(
	db: Database,
	action: string,
	target: string | null,
	details: Record<string, unknown> = {},
	ipAddress: string | null = null
): void {
	const now = new Date().toISOString();
	db.run(
		'INSERT INTO audit_log (action, target, details_json, ip_address, created_at) VALUES (?, ?, ?, ?, ?)',
		[action, target, JSON.stringify(details), ipAddress, now]
	);
}

export function getRecentAuditEvents(db: Database, limit = 100): AuditRow[] {
	return db
		.query('SELECT * FROM audit_log ORDER BY created_at DESC LIMIT ?')
		.all(limit) as AuditRow[];
}
