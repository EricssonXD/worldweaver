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
	const bind = String(input.bind ?? DEFAULT_HTTPS_SETTINGS.bind).trim();
	const origin = String(input.origin ?? '').trim();
	const origins = String(input.origins ?? '').trim();

	if (enabled && !validHost(host)) throw new Error('HTTPS host must be a valid hostname or IPv4 address');
	if (!isIpv4(bind)) throw new Error('HTTPS bind address must be an IPv4 address');
	if (enabled && bind === '0.0.0.0') throw new Error('HTTPS bind address must be the server LAN IPv4 address when using port 25555');

	let canonical: string;
	let allowed: string[];
	try {
		canonical = parseOrigins(origin)[0] ?? '';
		allowed = parseOrigins(origins);
	} catch (error) {
		throw new Error(error instanceof Error ? error.message : 'HTTPS origins are invalid');
	}
	if (!canonical || parseOrigins(origin).length !== 1) throw new Error('Canonical origin must contain exactly one origin');
	if (!allowed.includes(canonical)) throw new Error('Allowed origins must include the canonical origin');
	if (!enabled && !canonical.startsWith('http://')) throw new Error('Canonical origin must use http when HTTPS is disabled');
	if (enabled) {
		const expected = `https://${host}:${HTTPS_PORT}`;
		if (canonical !== expected) throw new Error(`Canonical origin must be ${expected}`);
		if (!allowed.includes(expected)) throw new Error('Allowed origins must include the canonical HTTPS origin');
	}

	return { enabled, host, bind, origin: canonical, origins: allowed.join(',') };
}
