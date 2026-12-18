import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveRoot } from './root';
import { writeJsonAtomic } from './atomic';

/** `override` is the user's choice; `detected` is what the browser reported. Either may be null. */
export interface TimeZoneSettings {
	override: string | null;
	detected: string | null;
}

// Charset check keeps the value safe to drop unquoted into compose YAML; Intl rejects unknown zones.
export function isValidTimeZone(value: string): boolean {
	if (!/^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)*$/.test(value)) return false;
	try {
		new Intl.DateTimeFormat(undefined, { timeZone: value });
		return true;
	} catch {
		return false;
	}
}

const timeZonePath = (root: string) => join(root, 'timezone.json');

export function readTimeZoneSettings(root = resolveRoot()): TimeZoneSettings {
	const path = timeZonePath(root);
	try {
		if (!existsSync(path)) return { override: null, detected: null };
		const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<TimeZoneSettings>;
		const ok = (v: unknown) => (typeof v === 'string' && isValidTimeZone(v) ? v : null);
		return { override: ok(raw.override), detected: ok(raw.detected) };
	} catch {
		return { override: null, detected: null };
	}
}

export function writeTimeZoneSettings(root: string, patch: Partial<TimeZoneSettings>): TimeZoneSettings {
	for (const value of Object.values(patch)) {
		if (value != null && !isValidTimeZone(value)) throw new Error(`Unknown timezone: ${value}`);
	}
	const next = { ...readTimeZoneSettings(root), ...patch };
	writeJsonAtomic(timeZonePath(root), next);
	return next;
}

/** Override, else the browser-detected zone, else the Worldweaver process's own zone. */
export function effectiveTimeZone(root = resolveRoot()): string {
	const { override, detected } = readTimeZoneSettings(root);
	return override ?? detected ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}
