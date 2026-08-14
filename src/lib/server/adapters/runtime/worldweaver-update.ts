import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic, readJsonFile } from '$lib/server/adapters/filesystem/atomic';
import { readHttpsSettings } from './https-settings';
import { WorldweaverError } from '$lib/server/core/errors';
import { runProcess } from './process-runner';

const PROJECT_NAME = 'worldweaver';
const STATUS_FILE = 'state/worldweaver-update.json';
const DOCKER = 'docker';

export type WorldweaverUpdateState = 'idle' | 'updating' | 'restarting' | 'complete' | 'failed';

export interface WorldweaverUpdateStatus {
	state: WorldweaverUpdateState;
	message: string;
	startedAt?: string;
	finishedAt?: string;
}

type ProcessRunner = (options: Parameters<typeof runProcess>[0]) => ReturnType<typeof runProcess>;

const IDLE_STATUS: WorldweaverUpdateStatus = { state: 'idle', message: '' };

export function updateStatusPath(root: string): string {
	return join(root, STATUS_FILE);
}

export function readWorldweaverUpdateStatus(root: string): WorldweaverUpdateStatus {
	try {
		const status = readJsonFile<WorldweaverUpdateStatus>(updateStatusPath(root));
		if (!status || typeof status.state !== 'string' || typeof status.message !== 'string') return IDLE_STATUS;
		return status;
	} catch {
		return IDLE_STATUS;
	}
}

function writeStatus(root: string, status: WorldweaverUpdateStatus): void {
	writeJsonAtomic(updateStatusPath(root), status);
}

function composeArgs(root: string): string[] {
	const httpsEnabled = readHttpsSettings(root).enabled;
	if (httpsEnabled && !existsSync(join(root, 'compose.https.yaml'))) {
		throw new WorldweaverError('UPDATE_FAILED', 'compose.https.yaml was not found in the Worldweaver installation directory');
	}
	const args = ['compose', '--project-name', PROJECT_NAME, '--project-directory', root];
	const settingsEnv = join(root, 'state/https-settings.env');
	if (existsSync(settingsEnv)) args.push('--env-file', settingsEnv);
	args.push('--file', join(root, 'compose.yaml'));
	if (existsSync(join(root, 'compose.local.yaml'))) args.push('--file', join(root, 'compose.local.yaml'));
	if (httpsEnabled) args.push('--file', join(root, 'compose.https.yaml'), '--profile', 'https');
	return args;
}

export function makeWorldweaverPullArgs(root: string): string[] {
	return [...composeArgs(root), 'pull', 'worldweaver'];
}

export function makeWorldweaverUpArgs(root: string): string[] {
	return [...composeArgs(root), 'up', '-d', '--no-deps', 'worldweaver'];
}

export async function performWorldweaverUpdate(root: string, execute: ProcessRunner = runProcess): Promise<void> {
	const startedAt = new Date().toISOString();
	try {
		const composePath = join(root, 'compose.yaml');
		if (!existsSync(composePath)) {
			throw new WorldweaverError('UPDATE_FAILED', 'Worldweaver Compose file was not found');
		}
		const compose = composeArgs(root);

		writeStatus(root, { state: 'updating', message: 'Downloading the latest Worldweaver image…', startedAt });
		const pull = await execute({ executable: DOCKER, args: [...compose, 'pull', 'worldweaver'], timeoutMs: 600_000 });
		if (pull.exitCode !== 0) {
			throw new WorldweaverError('UPDATE_FAILED', `Worldweaver image pull failed: ${pull.stderr || pull.stdout}`);
		}

		writeStatus(root, { state: 'restarting', message: 'Restarting Worldweaver with the updated image…', startedAt });
		const up = await execute({ executable: DOCKER, args: [...compose, 'up', '-d', '--no-deps', 'worldweaver'], timeoutMs: 600_000 });
		if (up.exitCode !== 0) {
			throw new WorldweaverError('UPDATE_FAILED', `Worldweaver restart failed: ${up.stderr || up.stdout}`);
		}

		writeStatus(root, { state: 'complete', message: 'Worldweaver updated successfully.', startedAt, finishedAt: new Date().toISOString() });
	} catch (error) {
		writeStatus(root, {
			state: 'failed',
			message: error instanceof Error ? error.message : 'Worldweaver update failed.',
			startedAt,
			finishedAt: new Date().toISOString()
		});
		throw error;
	}
}

export function markWorldweaverUpdateReady(root: string): void {
	const status = readWorldweaverUpdateStatus(root);
	if (status.state === 'restarting') {
		writeStatus(root, { ...status, state: 'complete', message: 'Worldweaver updated successfully.', finishedAt: new Date().toISOString() });
	}
}

export function requestWorldweaverUpdate(root: string, execute: ProcessRunner = runProcess): WorldweaverUpdateStatus {
	if (!existsSync(join(root, 'compose.yaml'))) {
		throw new WorldweaverError('UPDATE_FAILED', 'Worldweaver Compose file was not found');
	}
	composeArgs(root);
	const current = readWorldweaverUpdateStatus(root);
	if (current.state === 'updating' || current.state === 'restarting') {
		throw new WorldweaverError('UPDATE_IN_PROGRESS', 'A Worldweaver update is already in progress.');
	}

	const status: WorldweaverUpdateStatus = {
		state: 'updating',
		message: 'Starting the Worldweaver update…',
		startedAt: new Date().toISOString()
	};
	writeStatus(root, status);
	setTimeout(() => {
		void performWorldweaverUpdate(root, execute).catch(() => undefined);
	}, 0);
	return status;
}
