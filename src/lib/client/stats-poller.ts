/**
 * Polls `refresh` only while active (tab visible and shard running).
 * Becoming active refreshes immediately; becoming inactive stops the timer.
 */
export function createStatsPoller(refresh: () => void, intervalMs = 2000) {
	let timer: ReturnType<typeof setInterval> | undefined;
	const stop = () => {
		clearInterval(timer);
		timer = undefined;
	};
	return {
		setActive(active: boolean) {
			if (!active) return stop();
			if (timer) return;
			refresh();
			timer = setInterval(refresh, intervalMs);
		},
		stop
	};
}
