export const DAY_MS = 24 * 60 * 60 * 1000;

interface Sortable {
	displayName: string;
	runtimeState: string;
	lastRunAt: string | null;
}

const byName = (a: Sortable, b: Sortable) => a.displayName.localeCompare(b.displayName);

/** Recently run (running now or within 1 day) first, by name; then older runs, newest first; never-run last. */
export function sortByRecentlyRunning<T extends Sortable>(shards: T[], now = Date.now()): T[] {
	const lastRun = (s: T) => (s.runtimeState === 'running' ? now : s.lastRunAt ? Date.parse(s.lastRunAt) : 0);
	const recent = (s: T) => now - lastRun(s) <= DAY_MS;
	return [...shards].sort((a, b) => {
		if (recent(a) !== recent(b)) return recent(a) ? -1 : 1;
		if (!recent(a) && lastRun(a) !== lastRun(b)) return lastRun(b) - lastRun(a);
		return byName(a, b);
	});
}

export function sortByName<T extends Sortable>(shards: T[]): T[] {
	return [...shards].sort(byName);
}
