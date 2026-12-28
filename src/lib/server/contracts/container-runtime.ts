import type { ContainerObservation, CurrentStats } from '$lib/server/core/runtime-state';

export interface CommandResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

export interface ContainerRuntime {
	validateCompose(composePath: string, projectName: string): Promise<void>;
	pull(composePath: string, projectName: string): Promise<void>;
	streamPull(composePath: string, projectName: string, signal: AbortSignal): ReadableStream<Uint8Array>;
	up(composePath: string, projectName: string, signal?: AbortSignal): Promise<void>;
	stop(composePath: string, projectName: string, timeoutSeconds: number): Promise<void>;
	down(composePath: string, projectName: string): Promise<void>;
	inspect(containerName: string): Promise<ContainerObservation | null>;
	streamLogs(containerName: string, signal: AbortSignal, opts?: { tail?: string; since?: string; until?: string; follow?: boolean }): ReadableStream<Uint8Array>;
	execute(containerName: string, argv: string[]): Promise<CommandResult>;
	kill(containerName: string, signal: 'SIGINT'): Promise<void>;
	updateRestartPolicy(containerName: string, autoRestart: boolean): Promise<void>;
	currentStats(containerName: string): Promise<CurrentStats | null>;
	listManaged(): Promise<ContainerObservation[]>;
	removeContainer(containerName: string): Promise<void>;
}
