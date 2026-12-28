import type {
	ContainerRuntime,
	CommandResult
} from '$lib/server/contracts/container-runtime';
import type { ContainerObservation, CurrentStats } from '$lib/server/core/runtime-state';
import { WorldweaverError } from '$lib/server/core/errors';
import { runProcess, spawnProcess } from './process-runner';

// ── Argument builders (exported for testing) ──────────────────────────

export function makeValidateComposeArgs(composePath: string, projectName: string): string[] {
	return ['compose', '--project-name', projectName, '--file', composePath, 'config', '--quiet'];
}

export function makePullArgs(composePath: string, projectName: string): string[] {
	return ['compose', '--project-name', projectName, '--file', composePath, 'pull'];
}

export function makeUpArgs(composePath: string, projectName: string): string[] {
	return ['compose', '--project-name', projectName, '--file', composePath, 'up', '-d'];
}

export function makeStopArgs(composePath: string, projectName: string, timeoutSeconds: number): string[] {
	return ['compose', '--project-name', projectName, '--file', composePath, 'stop', '-t', String(timeoutSeconds)];
}

export function makeDownArgs(composePath: string, projectName: string): string[] {
	return ['compose', '--project-name', projectName, '--file', composePath, 'down'];
}

export function makeInspectArgs(containerName: string): string[] {
	return ['inspect', containerName];
}

export function makeLogsArgs(containerName: string, tail?: string, until?: string, follow = true, since?: string): string[] {
	const args = ['logs'];
	if (follow) args.push('--follow');
	args.push('--tail', tail ?? '200');
	if (since) args.push('--since', since);
	if (until) args.push('--until', until);
	args.push(containerName);
	return args;
}

export function makeExecArgs(containerName: string, argv: string[]): string[] {
	return ['exec', containerName, ...argv];
}

export function makeKillArgs(containerName: string, signal: 'SIGINT'): string[] {
	return ['kill', '--signal', signal, containerName];
}

export function makeUpdateRestartArgs(containerName: string, autoRestart: boolean): string[] {
	return ['update', `--restart=${autoRestart ? 'unless-stopped' : 'no'}`, containerName];
}

export function makeStatsArgs(containerName: string): string[] {
	return ['stats', '--no-stream', '--format', '{{json .}}', containerName];
}

export function makeListManagedArgs(): string[] {
	return ['ps', '-a', '--filter', 'label=worldweaver.managed=true', '--format', '{{json .}}'];
}

export function makeRemoveContainerArgs(containerName: string): string[] {
	return ['rm', '--force', containerName];
}

// ── Output parsers (exported for testing) ─────────────────────────────

const VALID_DOCKER_STATES = new Set<string>(['created', 'running', 'stopped', 'exited', 'paused']);

/** Map Docker inspect Status string to our canonical state type. */
function toObservationState(status: string): ContainerObservation['state'] {
	return VALID_DOCKER_STATES.has(status) ? (status as ContainerObservation['state']) : 'stopped';
}

export function parseInspectOutput(json: string): ContainerObservation | null {
	if (!json || json === 'null' || json === '[]' || json === '{}') return null;

	let parsed: unknown;
	try {
		parsed = JSON.parse(json);
	} catch {
		return null;
	}

	if (!Array.isArray(parsed) || parsed.length === 0) return null;

	const raw = parsed[0] as Record<string, unknown>;
	const name: string = (raw.Name as string) ?? '';
	const containerName = name.startsWith('/') ? name.slice(1) : name;

	const state = raw.State as Record<string, unknown> | undefined;
	const status: string = (state?.Status as string) ?? 'stopped';

	const config = raw.Config as Record<string, unknown> | undefined;
	const rawLabels = (config?.Labels as Record<string, string>) ?? {};

	return {
		containerName,
		state: toObservationState(status),
		status,
		labels: { ...rawLabels },
		...(typeof state?.StartedAt === 'string' ? { startedAt: state.StartedAt } : {})
	};
}

/** Parse a byte-size string like "512.3MiB", "128KiB", "1.5GiB", "1048576B" → MB. */
function parseMemoryMb(value: string): number {
	const match = value.match(/^([\d.]+)\s*(B|KiB|MiB|GiB)$/);
	if (!match) return 0;

	const num = parseFloat(match[1]);
	const unit = match[2];

	switch (unit) {
		case 'GiB': return num * 1024;
		case 'MiB': return num;
		case 'KiB': return num / 1024;
		case 'B':   return num / (1024 * 1024);
		default:    return num;
	}
}

export function parseStatsOutput(json: string): CurrentStats | null {
	if (!json || json.length === 0) return null;

	let parsed: Record<string, string>;
	try {
		parsed = JSON.parse(json);
	} catch {
		return null;
	}

	// Docker returns an error object for stopped containers
	if (parsed.message) return null;

	const cpuPct = parseFloat((parsed.CPUPerc ?? '0%').replace('%', ''));
	const memUsage = parsed.MemUsage ?? '0B / 0B';
	const memPart = memUsage.split('/')[0].trim();
	const memPct = parseFloat((parsed.MemPerc ?? '0%').replace('%', ''));

	return {
		cpuPercent: cpuPct,
		memoryMb: parseMemoryMb(memPart),
		memoryPercent: memPct
	};
}

export function parseContainerListOutput(output: string): ContainerObservation[] {
	if (!output || output.length === 0) return [];

	const results: ContainerObservation[] = [];
	const lines = output.trim().split('\n');

	for (const rawLine of lines) {
		const line = rawLine.trim();
		if (!line) continue;

		let parsed: Record<string, string>;
		try {
			parsed = JSON.parse(line);
		} catch {
			continue;
		}

		const labels: Record<string, string> = {};
		const labelsStr = parsed.Labels ?? '';
		if (labelsStr) {
			for (const pair of labelsStr.split(',')) {
				const eqIdx = pair.indexOf('=');
				if (eqIdx > 0) {
					labels[pair.slice(0, eqIdx)] = pair.slice(eqIdx + 1);
				}
			}
		}

		results.push({
			containerName: parsed.Names ?? '',
			state: toObservationState(parsed.State ?? 'stopped'),
			status: parsed.Status ?? '',
			labels
		});
	}

	return results;
}

// ── ContainerRuntime implementation ────────────────────────────────────

/**
 * Runtime adapter that drives Docker via the CLI and Compose plugin.
 *
 * All methods use `runProcess`/`spawnProcess` from the guarded process runner,
 * which enforces the executable allowlist and argument-array-only execution.
 */
export class DockerCliRuntime implements ContainerRuntime {
	private readonly dockerExecutable = 'docker';

	async validateCompose(composePath: string, projectName: string): Promise<void> {
		const args = makeValidateComposeArgs(composePath, projectName);
		const result = await runProcess({
			executable: this.dockerExecutable,
			args,
			timeoutMs: 30_000
		});

		if (result.exitCode !== 0) {
			throw new WorldweaverError(
				'COMPOSE_VALIDATION_FAILED',
				`Docker Compose validation failed: ${result.stderr || result.stdout}`,
				{ composePath, projectName, exitCode: result.exitCode }
			);
		}
	}

	async pull(composePath: string, projectName: string): Promise<void> {
		const args = makePullArgs(composePath, projectName);
		const result = await runProcess({
			executable: this.dockerExecutable,
			args,
			timeoutMs: 300_000 // 5 min for image pulls
		});

		if (result.exitCode !== 0) {
			throw new WorldweaverError(
				'DOCKER_COMMAND_FAILED',
				`Docker pull failed: ${result.stderr || result.stdout}`,
				{ projectName, exitCode: result.exitCode }
			);
		}
	}

	/** Stream `docker compose pull` stderr progress lines to the client. */
	streamPull(composePath: string, projectName: string, signal: AbortSignal): ReadableStream<Uint8Array> {
		const args = makePullArgs(composePath, projectName);
		return spawnProcess({
			executable: this.dockerExecutable,
			args,
			signal
		});
	}

	async up(composePath: string, projectName: string, signal?: AbortSignal): Promise<void> {
		const args = makeUpArgs(composePath, projectName);
		const result = await runProcess({
			executable: this.dockerExecutable,
			args,
			timeoutMs: 600_000, // image pulls can take several minutes
			signal
		});

		if (result.exitCode !== 0) {
			throw new WorldweaverError(
				'DOCKER_COMMAND_FAILED',
				`Docker Compose up failed: ${result.stderr || result.stdout}`,
				{ projectName, exitCode: result.exitCode }
			);
		}
	}

	async stop(composePath: string, projectName: string, timeoutSeconds: number): Promise<void> {
		const args = makeStopArgs(composePath, projectName, timeoutSeconds);
		const result = await runProcess({
			executable: this.dockerExecutable,
			args,
			timeoutMs: (timeoutSeconds + 10) * 1000
		});

		if (result.exitCode !== 0) {
			throw new WorldweaverError(
				'DOCKER_COMMAND_FAILED',
				`Docker Compose stop failed: ${result.stderr || result.stdout}`,
				{ projectName, exitCode: result.exitCode }
			);
		}
	}

	async down(composePath: string, projectName: string): Promise<void> {
		const args = makeDownArgs(composePath, projectName);
		const result = await runProcess({
			executable: this.dockerExecutable,
			args,
			timeoutMs: 330_000 // must outlast stop_grace_period (policy max 300 s): a crashed Forge ignores the stop signal
		});

		if (result.exitCode !== 0) {
			throw new WorldweaverError(
				'DOCKER_COMMAND_FAILED',
				`Docker Compose down failed: ${result.stderr || result.stdout}`,
				{ projectName, exitCode: result.exitCode }
			);
		}
	}

	async assertStopped(containerName: string): Promise<void> {
		try {
			const result = await runProcess({ executable: this.dockerExecutable, args: ['inspect', '--type', 'container', '--format', '{{.State.Status}}', containerName], timeoutMs: 10_000 });
			if (result.exitCode !== 0 && /^(?:Error(?: response from daemon)?: )?No such (?:object|container): [^\n]+$/i.test(result.stderr.trim())) return;
			const status = result.stdout.trim();
			if (result.exitCode === 0 && ['created', 'exited', 'stopped'].includes(status)) return;
			if (result.exitCode === 0 && ['running', 'paused', 'restarting', 'removing'].includes(status)) throw new WorldweaverError('SHARD_STATE_CONFLICT', 'Stop the shard before proceeding');
		} catch (err) {
			if (err instanceof WorldweaverError && err.code === 'SHARD_STATE_CONFLICT') throw err;
		}
		throw new WorldweaverError('DOCKER_UNAVAILABLE', 'Could not verify that the shard is stopped');
	}

	async inspect(containerName: string): Promise<ContainerObservation | null> {
		const args = makeInspectArgs(containerName);
		const result = await runProcess({
			executable: this.dockerExecutable,
			args,
			timeoutMs: 10_000
		});

		if (result.exitCode !== 0) return null;
		return parseInspectOutput(result.stdout);
	}

	streamLogs(containerName: string, signal: AbortSignal, opts?: { tail?: string; since?: string; until?: string; follow?: boolean }): ReadableStream<Uint8Array> {
		const args = makeLogsArgs(containerName, opts?.tail, opts?.until, opts?.follow ?? true, opts?.since);
		return spawnProcess({
			executable: this.dockerExecutable,
			args,
			signal
		});
	}

	async execute(containerName: string, argv: string[]): Promise<CommandResult> {
		const args = makeExecArgs(containerName, argv);
		const result = await runProcess({
			executable: this.dockerExecutable,
			args,
			timeoutMs: 30_000
		});

		return {
			exitCode: result.exitCode,
			stdout: result.stdout,
			stderr: result.stderr
		};
	}

	async kill(containerName: string, signal: 'SIGINT'): Promise<void> {
		const result = await runProcess({
			executable: this.dockerExecutable,
			args: makeKillArgs(containerName, signal),
			timeoutMs: 30_000
		});

		if (result.exitCode !== 0) {
			throw new WorldweaverError(
				'DOCKER_COMMAND_FAILED',
				`Docker kill failed: ${result.stderr || result.stdout}`,
				{ containerName, signal, exitCode: result.exitCode }
			);
		}
	}

	async updateRestartPolicy(containerName: string, autoRestart: boolean): Promise<void> {
		const result = await runProcess({
			executable: this.dockerExecutable,
			args: makeUpdateRestartArgs(containerName, autoRestart),
			timeoutMs: 30_000
		});

		if (result.exitCode !== 0) {
			throw new WorldweaverError(
				'DOCKER_COMMAND_FAILED',
				`Docker restart policy update failed: ${result.stderr || result.stdout}`,
				{ containerName, autoRestart, exitCode: result.exitCode }
			);
		}
	}

	async removeContainer(containerName: string): Promise<void> {
		const result = await runProcess({
			executable: this.dockerExecutable,
			args: makeRemoveContainerArgs(containerName),
			timeoutMs: 30_000
		});

		if (result.exitCode !== 0) {
			throw new WorldweaverError(
				'DOCKER_COMMAND_FAILED',
				`Docker container removal failed: ${result.stderr || result.stdout}`,
				{ containerName, exitCode: result.exitCode }
			);
		}
	}

	async currentStats(containerName: string): Promise<CurrentStats | null> {
		const args = makeStatsArgs(containerName);
		const result = await runProcess({
			executable: this.dockerExecutable,
			args,
			timeoutMs: 10_000
		});

		if (result.exitCode !== 0) return null;
		return parseStatsOutput(result.stdout);
	}

	async listManaged(): Promise<ContainerObservation[]> {
		const args = makeListManagedArgs();
		const result = await runProcess({
			executable: this.dockerExecutable,
			args,
			timeoutMs: 15_000
		});

		if (result.exitCode !== 0) return [];
		return parseContainerListOutput(result.stdout);
	}
}
