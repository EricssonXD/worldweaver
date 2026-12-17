export type UsageStats = { cpuPercent: number | null; memoryMb: number; memoryPercent: number; players?: { online: number; max: number } | null };

const cache = new Map<string, UsageStats>();
const keyFor = (owner: number, shard: string) => `worldweaver:stats:${JSON.stringify([owner, shard])}`;

export function getCachedStats(owner: number | undefined, shard: string): UsageStats | undefined {
	if (typeof window === 'undefined' || owner === undefined) return undefined;
	const key = keyFor(owner, shard);
	let raw: string | null;
	try { raw = window.sessionStorage.getItem(key); } catch { return cache.get(key); }
	if (raw === null) return cache.get(key);
	try {
		const stats = JSON.parse(raw);
		if (stats && (stats.cpuPercent === null || (typeof stats.cpuPercent === 'number' && Number.isFinite(stats.cpuPercent))) &&
			typeof stats.memoryMb === 'number' && Number.isFinite(stats.memoryMb) &&
			typeof stats.memoryPercent === 'number' && Number.isFinite(stats.memoryPercent)) return stats;
		return undefined;
	} catch {
		return undefined;
	}
}

export function cacheStats(owner: number | undefined, shard: string, stats: UsageStats): void {
	if (typeof window === 'undefined' || owner === undefined) return;
	const key = keyFor(owner, shard);
	cache.set(key, stats);
	try { window.sessionStorage.setItem(key, JSON.stringify(stats)); } catch { /* Storage may be unavailable. */ }
}

export function clearCachedStats(owner: number | undefined, shard: string): void {
	if (typeof window === 'undefined' || owner === undefined) return;
	const key = keyFor(owner, shard);
	cache.delete(key);
	try { window.sessionStorage.removeItem(key); } catch { /* Storage may be unavailable. */ }
}
