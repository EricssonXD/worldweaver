export type DerivedRuntimeState =
	| 'stopped'
	| 'starting'
	| 'running'
	| 'unhealthy'
	| 'stopping'
	| 'inconsistent'
	| 'missing';

export interface ContainerObservation {
	containerName: string;
	state: 'created' | 'running' | 'stopped' | 'exited' | 'paused';
	status: string;
	labels: Record<string, string>;
	/** Docker's start time of the current (or last) run. */
	startedAt?: string;
}

export interface CurrentStats {
	cpuPercent: number;
	memoryMb: number;
	memoryPercent: number;
}

export function allocatedStats(stats: CurrentStats | null, cpuLimit: unknown) {
	if (!stats) return null;
	const cpuPercent = typeof cpuLimit === 'number' && Number.isFinite(cpuLimit) && cpuLimit > 0
		? stats.cpuPercent / cpuLimit
		: NaN;
	return { ...stats, cpuPercent: Number.isFinite(cpuPercent) ? cpuPercent : null };
}
