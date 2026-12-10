import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic, readJsonFile } from '$lib/server/adapters/filesystem/atomic';
import { composeCommand, currentWorldweaverImage, helperRunArgs, helperScript, readHttpsSettings } from './https-settings';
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

// An interrupted recreate leaves a never-started `<id>_worldweaver` copy that blocks the next `up`.
const REMOVE_STALE_CREATED =
	"docker ps -aq --filter label=com.docker.compose.project=worldweaver --filter label=com.docker.compose.service=worldweaver --filter status=created | xargs -r docker rm -f";

/** Detached helper that recreates worldweaver from outside it and records the final status. */
export function makeWorldweaverUpdateHelperArgs(root: string, image: string): string[] {
	const up = composeCommand(makeWorldweaverUpArgs(root));
	const script = helperScript(updateStatusPath(root), [`{ ${REMOVE_STALE_CREATED}; ${up} || { ${REMOVE_STALE_CREATED}; ${up}; }; }`],
		'{"state":"failed","message":"Worldweaver restart failed."}',
		'{"state":"complete","message":"Worldweaver updated successfully."}');
	return helperRunArgs('update', root, image, script);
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

		// Running `compose up` in-process would kill this container before the replacement starts.
		const image = await currentWorldweaverImage(execute, 'UPDATE_FAILED');
		writeStatus(root, { state: 'restarting', message: 'Restarting Worldweaver with the updated image…', startedAt });
		const helper = await execute({ executable: DOCKER, args: makeWorldweaverUpdateHelperArgs(root, image), timeoutMs: 30_000 });
		if (helper.exitCode !== 0) {
			throw new WorldweaverError('UPDATE_FAILED', `Could not start the Worldweaver restart job: ${helper.stderr || helper.stdout}`);
		}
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

/**
 * Startup recovery. The pull runs in this process, so a boot during 'updating' means it died;
 * a boot during 'restarting' means the helper's recreate brought us up (it may still write
 * its own final status).
 */
export function markWorldweaverUpdateReady(root: string): void {
	const status = readWorldweaverUpdateStatus(root);
	const finishedAt = new Date().toISOString();
	if (status.state === 'restarting') {
		writeStatus(root, { ...status, state: 'complete', message: 'Worldweaver updated successfully.', finishedAt });
	} else if (status.state === 'updating') {
		writeStatus(root, { ...status, state: 'failed', message: 'Worldweaver restarted before the update finished. Try again.', finishedAt });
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
