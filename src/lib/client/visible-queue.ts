export function createVisibleQueue(run: (id: string, signal: AbortSignal) => Promise<void>, limit = 3) {
	const controller = new AbortController();
	const waiting = new Set<string>();
	const started = new Set<string>();
	let active = 0;
	function drain() {
		while (!controller.signal.aborted && active < limit && waiting.size) {
			const id = waiting.values().next().value!;
			waiting.delete(id);
			started.add(id);
			active++;
			void Promise.resolve().then(() => { if (!controller.signal.aborted) return run(id, controller.signal); }).catch(() => {}).finally(() => {
				active--;
				drain();
			});
		}
	}
	return {
		setVisible(id: string, visible: boolean) {
			if (controller.signal.aborted || started.has(id)) return;
			if (visible) waiting.add(id);
			else waiting.delete(id);
			drain();
		},
		stop() { waiting.clear(); controller.abort(); }
	};
}
