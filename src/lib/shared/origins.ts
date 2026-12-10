const DEFAULT_ORIGIN = 'http://localhost:25555';

type Env = Record<string, string | undefined>;

export function parseOrigins(value: string | undefined, fallback = DEFAULT_ORIGIN): string[] {
	const origins = (value?.trim() ? value : fallback)
		.split(',')
		.map((origin) => origin.trim())
		.filter(Boolean)
		.map((origin) => {
			const parsed = new URL(origin);
			if (!['http:', 'https:'].includes(parsed.protocol) || parsed.pathname !== '/' || parsed.search || parsed.hash) {
				throw new Error(`Invalid Worldweaver origin: ${origin}`);
			}
			return parsed.origin;
		});

	return [...new Set(origins)];
}

export function configuredOrigins(env: Env = process.env): string[] {
	return parseOrigins(env.WORLDWEAVER_ORIGINS, env.ORIGIN ?? DEFAULT_ORIGIN);
}

/**
 * X-Forwarded-* is client-controlled unless a proxy we deploy overwrites it: the https
 * Compose profile's nginx, the dev HTTPS proxy, or an operator's own (WORLDWEAVER_TRUST_PROXY=1).
 */
export function trustsForwardedHeaders(env: Env = process.env): boolean {
	return env.WORLDWEAVER_TRUST_PROXY === '1' ||
		env.WORLDWEAVER_DEV_BEHIND_HTTPS_PROXY === '1' ||
		(env.COMPOSE_PROFILES ?? '').split(',').map((profile) => profile.trim()).includes('https');
}

function forwardedHeader(request: Request, name: string, env: Env): string | undefined {
	return trustsForwardedHeaders(env) ? request.headers.get(name)?.split(',')[0]?.trim() : undefined;
}

export function requestProtocol(request: Request, fallback: URL, env: Env = process.env): string {
	return forwardedHeader(request, 'x-forwarded-proto', env) || fallback.protocol.slice(0, -1);
}

export function requestOrigin(request: Request, fallback: URL, env: Env = process.env): string {
	const host = forwardedHeader(request, 'x-forwarded-host', env) || request.headers.get('host') || fallback.host;
	return new URL(`${requestProtocol(request, fallback, env)}://${host}`).origin;
}

export function originError(origin: string | null, _configured: string[], request?: Request): Response {
	const message = origin
		? `This Worldweaver origin is not supported: ${origin}. Cross-origin requests must be listed in WORLDWEAVER_ORIGINS as a comma-separated URL list, then restart Worldweaver.`
		: `Worldweaver could not verify this request origin. Configure WORLDWEAVER_ORIGINS as a comma-separated URL list, then restart Worldweaver.`;
	const wantsJson = request?.headers.get('accept')?.includes('application/json');
	const body = wantsJson ? JSON.stringify({ code: 'ORIGIN_UNSUPPORTED', message }) : message;
	return new Response(body, {
		status: 403,
		headers: { 'content-type': wantsJson ? 'application/json' : 'text/plain; charset=utf-8' }
	});
}

export function validateRequestOrigin(request: Request, fallback: URL, env: Env = process.env): Response | null {
	if (env.NODE_ENV !== 'production') return null;

	let configured: string[];
	try {
		configured = configuredOrigins(env);
	} catch (error) {
		return originError(null, [error instanceof Error ? error.message : 'invalid configuration'], request);
	}

	const originHeader = request.headers.get('origin');
	let own: string | null = null;
	try {
		own = requestOrigin(request, fallback, env);
	} catch {
		if (!originHeader) return originError(null, configured, request);
	}
	const current = originHeader || own!;
	// Same-origin (Origin equals the address the browser used) needs no allowlist entry.
	const isAllowed = current === own || configured.includes(current);
	const contentType = (request.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
	const isFormMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) &&
		['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'].includes(contentType);

	if (!isAllowed || (isFormMutation && !originHeader)) return originError(originHeader || current, configured, request);
	return null;
}
