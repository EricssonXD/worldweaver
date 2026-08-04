import type { Database } from 'bun:sqlite';

export interface SettingsRow {
	id: number;
	curseforge_api_key: string | null;
	tcp_port_start: number;
	tcp_port_end: number;
	udp_port_start: number;
	udp_port_end: number;
}

export const DEFAULT_SETTINGS: SettingsRow = {
	id: 1,
	curseforge_api_key: null,
	tcp_port_start: 25565,
	tcp_port_end: 26000,
	udp_port_start: 25565,
	udp_port_end: 26000
};

export function getSettings(db: Database): SettingsRow {
	const row = db.query('SELECT * FROM settings WHERE id = 1').get() as SettingsRow | null;
	return row ?? DEFAULT_SETTINGS;
}

export function updateSettings(
	db: Database,
	settings: Partial<Omit<SettingsRow, 'id'>>
): void {
	const current = getSettings(db);
	const updated = { ...current, ...settings };

	db.run(
		`UPDATE settings SET
      curseforge_api_key = ?,
      tcp_port_start = ?, tcp_port_end = ?,
      udp_port_start = ?, udp_port_end = ?
    WHERE id = 1`,
		[
			updated.curseforge_api_key,
			updated.tcp_port_start,
			updated.tcp_port_end,
			updated.udp_port_start,
			updated.udp_port_end
		]
	);
}
