const RELEASE_URL = 'https://api.github.com/repos/EricssonXD/worldweaver/releases/latest';
const REGISTRY = 'https://ghcr.io/v2/ericssonxd/worldweaver/manifests/';

export async function checkWorldweaverRelease(current: string, fetcher: typeof fetch = fetch): Promise<{ latest: string | null; available: boolean; error: boolean }> {
	const unavailable = { latest: null, available: false, error: true };
	if (!/^v\d+\.\d+\.\d+$/.test(current)) return unavailable;
	try {
		const signal = AbortSignal.timeout(5000);
		const release = await fetcher(RELEASE_URL, { signal, headers: { 'User-Agent': 'Worldweaver', Accept: 'application/vnd.github+json' } });
		if (!release.ok) return unavailable;
		const tag = (await release.json() as { tag_name?: unknown }).tag_name;
		if (typeof tag !== 'string' || !/^v\d+\.\d+\.\d+$/.test(tag)) return unavailable;
		const parts = (v: string) => v.slice(1).split('.').map(BigInt);
		const a = parts(tag), b = parts(current);
		const newer = a.some((n, i) => n > b[i] && a.slice(0, i).every((p, j) => p === b[j]));
		if (!newer) return { latest: tag, available: false, error: false };
		// A GitHub release precedes its image build; only advertise once latest points to that image.
		const auth = await fetcher('https://ghcr.io/token?scope=repository:ericssonxd/worldweaver:pull', { signal });
		if (!auth.ok) return unavailable;
		const token = (await auth.json() as { token?: unknown }).token;
		if (typeof token !== 'string' || !token) return unavailable;
		const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' };
		const [published, latest] = await Promise.all([tag, 'latest'].map((ref) => fetcher(REGISTRY + ref, { method: 'HEAD', headers, signal })));
		if (!published.ok || !latest.ok) return unavailable;
		const digest = published.headers.get('docker-content-digest');
		return { latest: tag, available: Boolean(digest && digest === latest.headers.get('docker-content-digest')), error: false };
	} catch {
		return unavailable;
	}
}
