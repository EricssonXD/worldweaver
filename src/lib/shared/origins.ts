const DEFAULT_ORIGIN = 'http://localhost:25555';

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

export function configuredOrigins(env: Record<string, string | undefined> = process.env): string[] {
	return parseOrigins(env.WORLDWEAVER_ORIGINS, env.ORIGIN ?? DEFAULT_ORIGIN);
}

export function requestProtocol(request: Request, fallback: URL): string {
	return request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || fallback.protocol.slice(0, -1);
}

export function requestOrigin(request: Request, fallback: URL): string {
	const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
	const host = forwardedHost || request.headers.get('host') || fallback.host;
	return new URL(`${requestProtocol(request, fallback)}://${host}`).origin;
}

export function originError(origin: string | null, _configured: string[], request?: Request): Response {
	const message = origin
		? `This Worldweaver origin is not supported: ${origin}. Add it to WORLDWEAVER_ORIGINS as a comma-separated URL list, then restart Worldweaver.`
		: `Worldweaver could not verify this request origin. Configure WORLDWEAVER_ORIGINS as a comma-separated URL list, then restart Worldweaver.`;
	const wantsJson = request?.headers.get('accept')?.includes('application/json');
	const body = wantsJson ? JSON.stringify({ code: 'ORIGIN_UNSUPPORTED', message }) : message;
	return new Response(body, {
		status: 403,
		headers: { 'content-type': wantsJson ? 'application/json' : 'text/plain; charset=utf-8' }
	});
}

export function validateRequestOrigin(request: Request, fallback: URL, env?: Record<string, string | undefined>): Response | null {
	if ((env ?? process.env).NODE_ENV !== 'production') return null;

	let configured: string[];
	try {
		configured = configuredOrigins(env);
	} catch (error) {
		return originError(null, [error instanceof Error ? error.message : 'invalid configuration'], request);
	}

	const originHeader = request.headers.get('origin');
	let current: string;
	try {
		current = originHeader || requestOrigin(request, fallback);
	} catch {
		return originError(originHeader, configured, request);
	}
	const isAllowed = configured.includes(current);
	const contentType = (request.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
	const isFormMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) &&
		['application/x-www-form-urlencoded', 'multipart/form-data', 'text/plain'].includes(contentType);

	if (!isAllowed || (isFormMutation && !originHeader)) return originError(originHeader || current, configured, request);
	return null;
}
