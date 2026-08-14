import { parseOrigins } from './origins';

export interface HttpsDeploymentSettings {
	enabled: boolean;
	host: string;
	bind: string;
	origin: string;
	origins: string;
}

export const DEFAULT_HTTPS_SETTINGS: HttpsDeploymentSettings = {
	enabled: false,
	host: '',
	bind: '0.0.0.0',
	origin: 'http://localhost:25555',
	origins: 'http://localhost:25555'
};

const HTTPS_PORT = 25555;
const WILDCARD_BIND = '0.0.0.0';
const HTTP_DEFAULT_ORIGIN = 'http://localhost:25555';
const HOSTNAME_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

function isIpv4(value: string): boolean {
	const parts = value.split('.');
	return parts.length === 4 && parts.every((part) => /^(?:0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
}

function validHost(value: string): boolean {
	return value.length <= 253 && (isIpv4(value) || HOSTNAME_PATTERN.test(value));
}

export function normalizeHttpsSettings(input: Partial<HttpsDeploymentSettings>): HttpsDeploymentSettings {
	const enabled = input.enabled === true;
	const host = String(input.host ?? '').trim().toLowerCase();
	const origin = String(input.origin ?? '').trim();
	const origins = String(input.origins ?? '').trim();

	if (enabled && !validHost(host)) throw new Error('HTTPS host must be a valid hostname or IPv4 address');

	if (!enabled) {
		try {
			const allowed = parseOrigins(origins);
			const canonicalOrigins = parseOrigins(origin);
			const canonical = canonicalOrigins[0] ?? '';
			const validHttp = canonicalOrigins.length === 1 && allowed.includes(canonical) &&
				canonical.startsWith('http://') && allowed.every((value) => value.startsWith('http://'));
			if (validHttp) return { enabled, host, bind: WILDCARD_BIND, origin: canonical, origins: allowed.join(',') };
		} catch {
			// Disabling HTTPS restores the safe HTTP defaults for stale or invalid HTTPS values.
		}
		return { enabled, host, bind: WILDCARD_BIND, origin: HTTP_DEFAULT_ORIGIN, origins: HTTP_DEFAULT_ORIGIN };
	}

	let canonical: string;
	let allowed: string[];
	try {
		const canonicalOrigins = parseOrigins(origin);
		canonical = canonicalOrigins[0] ?? '';
		if (canonicalOrigins.length !== 1) throw new Error('Canonical origin must contain exactly one origin');
		allowed = parseOrigins(origins);
	} catch (error) {
		throw new Error(error instanceof Error ? error.message : 'HTTPS origins are invalid');
	}
	const expected = `https://${host}:${HTTPS_PORT}`;
	if (canonical !== expected) throw new Error(`Canonical origin must be ${expected}`);
	if (!allowed.includes(canonical)) throw new Error('Allowed origins must include the canonical HTTPS origin');
	if (!allowed.every((value) => value.startsWith('https://') && new URL(value).port === String(HTTPS_PORT))) {
		throw new Error('HTTPS allowed origins must use https and port 25555');
	}

	return { enabled, host, bind: WILDCARD_BIND, origin: canonical, origins: allowed.join(',') };
}
