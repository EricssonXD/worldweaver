import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_HTTPS_SETTINGS, normalizeHttpsSettings, type HttpsDeploymentSettings } from '$lib/shared/https-settings';
import { readJsonFile, writeJsonAtomic, writeTextAtomic } from '$lib/server/adapters/filesystem/atomic';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { WorldweaverError } from '$lib/server/core/errors';
import { runProcess } from './process-runner';

const PROJECT_NAME = 'worldweaver';
const DOCKER_SOCKET = '/var/run/docker.sock';

/** Group that owns the Docker socket. Older compose files never pass DOCKER_GID into the container, so ask the socket itself. */
export function dockerSocketGid(): string {
	if (process.env.DOCKER_GID) return process.env.DOCKER_GID;
	try {
		return String(statSync(DOCKER_SOCKET).gid);
	} catch {
		return '998';
	}
}
const SETTINGS_FILE = 'state/https-settings.json';
const ENV_FILE = 'state/https-settings.env';
const STATUS_FILE = 'state/https-settings-status.json';
// Staged until the apply helper's `compose up` succeeds, so a failed apply never reaches self-update.
const PENDING_SETTINGS_FILE = 'state/https-settings.pending.json';
const PENDING_ENV_FILE = 'state/https-settings.pending.env';
const APPLY_HELPER = 'https-settings-apply';

type ProcessRunner = (options: Parameters<typeof runProcess>[0]) => ReturnType<typeof runProcess>;

export type HttpsSettingsApplyState = 'idle' | 'applying' | 'complete' | 'failed';

export interface HttpsSettingsApplyStatus {
	state: HttpsSettingsApplyState;
	message: string;
	startedAt?: string;
	finishedAt?: string;
}

const IDLE_STATUS: HttpsSettingsApplyStatus = { state: 'idle', message: '' };

function settingsPath(root: string): string {
	return join(root, SETTINGS_FILE);
}

function envPath(root: string): string {
	return join(root, ENV_FILE);
}

function statusPath(root: string): string {
	return join(root, STATUS_FILE);
}

function fromEnvironment(env: Record<string, string | undefined>): HttpsDeploymentSettings {
	const origin = env.WORLDWEAVER_ORIGIN ?? env.ORIGIN ?? DEFAULT_HTTPS_SETTINGS.origin;
	return {
		enabled: (env.COMPOSE_PROFILES ?? '').split(',').map((value) => value.trim()).includes('https'),
		host: env.WORLDWEAVER_HTTPS_HOST ?? '',
		bind: env.WORLDWEAVER_HTTPS_BIND ?? DEFAULT_HTTPS_SETTINGS.bind,
		origin,
		origins: env.WORLDWEAVER_ORIGINS ?? origin
	};
}

export function readHttpsSettings(root = resolveRoot(), env: Record<string, string | undefined> = process.env): HttpsDeploymentSettings {
	if (existsSync(settingsPath(root))) {
		return normalizeHttpsSettings(readJsonFile<Partial<HttpsDeploymentSettings>>(settingsPath(root)));
	}
	const current = fromEnvironment(env);
	try { return normalizeHttpsSettings(current); } catch { return current; }
}

export function writeHttpsSettings(root: string, settings: HttpsDeploymentSettings, path = settingsPath(root)): void {
	const normalized = normalizeHttpsSettings(settings);
	writeJsonAtomic(path, normalized);
}

export function readHttpsSettingsApplyStatus(root = resolveRoot()): HttpsSettingsApplyStatus {
	try {
		const status = readJsonFile<HttpsSettingsApplyStatus>(statusPath(root));
		if (!status || typeof status.state !== 'string' || typeof status.message !== 'string') return IDLE_STATUS;
		return status;
	} catch {
		return IDLE_STATUS;
	}
}

function writeStatus(root: string, status: HttpsSettingsApplyStatus): void {
	writeJsonAtomic(statusPath(root), status);
}

function envLine(name: string, value: string): string {
	const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
	return `${name}="${escaped}"\n`;
}

export function writeHttpsComposeEnv(root: string, settings: HttpsDeploymentSettings, env: Record<string, string | undefined> = process.env, path = envPath(root)): string {
	const normalized = normalizeHttpsSettings(settings);
	const content = [
		envLine('WORLDWEAVER_UID', env.WORLDWEAVER_UID ?? '1000'),
		envLine('WORLDWEAVER_GID', env.WORLDWEAVER_GID ?? '1000'),
		envLine('DOCKER_GID', env.DOCKER_GID ?? dockerSocketGid()),
		envLine('WORLDWEAVER_HOST_ROOT', root),
		// HTTPS publishes through nginx; HTTP must stay reachable from the LAN after HTTPS is turned off.
		envLine('WORLDWEAVER_BIND', normalized.enabled ? '127.0.0.1' : '0.0.0.0'),
		envLine('WORLDWEAVER_ORIGIN', normalized.origin),
		envLine('WORLDWEAVER_ORIGINS', normalized.origins),
		envLine('COMPOSE_PROFILES', normalized.enabled ? 'https' : ''),
		envLine('WORLDWEAVER_HTTPS_HOST', normalized.host),
		envLine('WORLDWEAVER_HTTPS_BIND', normalized.bind),
		envLine('TZ', env.TZ ?? 'UTC')
	].join('');
	writeTextAtomic(path, content, 0o640);
	return path;
}

function composeBaseArgs(root: string, envFile: string, includeHttpsOverride = false): string[] {
	const args = [
		'compose',
		'--project-name', PROJECT_NAME,
		'--project-directory', root,
		'--env-file', envFile,
		'--file', join(root, 'compose.yaml')
	];
	if (existsSync(join(root, 'compose.local.yaml'))) args.push('--file', join(root, 'compose.local.yaml'));
	if (includeHttpsOverride) args.push('--file', join(root, 'compose.https.yaml'));
	return args;
}

export function makeHttpsComposeConfigArgs(root: string, settings: HttpsDeploymentSettings, envFile: string): string[] {
	return [
		...composeBaseArgs(root, envFile, settings.enabled),
		...(settings.enabled ? ['--profile', 'https'] : []),
		'config', '--quiet'
	];
}

export function makeHttpsComposeUpArgs(root: string, settings: HttpsDeploymentSettings, envFile: string): string[] {
	return [
		...composeBaseArgs(root, envFile, settings.enabled),
		...(settings.enabled ? ['--profile', 'https'] : []),
		'up', '-d', '--force-recreate', ...(settings.enabled ? [] : ['--no-deps', 'worldweaver'])
	];
}

export function makeHttpsComposeRemoveArgs(root: string, envFile: string): string[] {
	return [...composeBaseArgs(root, envFile, true), '--profile', 'https', 'rm', '--stop', '--force', 'worldweaver-https'];
}

function shellQuote(value: string): string {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

export function composeCommand(args: string[]): string {
	return ['docker', ...args].map(shellQuote).join(' ');
}

/** Shell script that runs `commands` in order and records the outcome in a JSON status file. */
export function helperScript(statusFile: string, commands: string[], failed: string, complete: string): string {
	return [
		'set -eu',
		`status=${shellQuote(statusFile)}`,
		'write_status() { tmp="$status.tmp.$$"; printf \'%s\\n\' "$1" > "$tmp"; mv "$tmp" "$status"; }',
		...commands.map((command) => `if ! ${command}; then write_status ${shellQuote(failed)}; exit 1; fi`),
		`write_status ${shellQuote(complete)}`
	].join('\n');
}

/**
 * `docker run` args for a detached one-shot helper that drives the host daemon from
 * outside the worldweaver container, so recreating worldweaver cannot kill the job.
 */
export function helperRunArgs(
	kind: string,
	root: string,
	image: string,
	script: string,
	uid = process.env.WORLDWEAVER_UID ?? '1000',
	gid = process.env.WORLDWEAVER_GID ?? '1000',
	dockerGid = dockerSocketGid()
): string[] {
	return [
		'run', '--detach', '--rm', '--name', `worldweaver-${kind}-${crypto.randomUUID().slice(0, 8)}`,
		'--label', `worldweaver.helper=${kind}`,
		'--user', `${uid}:${gid}`,
		'--group-add', dockerGid,
		// Compose reads these from the shell env (the image sets BODY_SIZE_LIMIT=16M) and no env file
		// carries them, so pass the running worldweaver's values through or a recreate resets them.
		'--env', 'BODY_SIZE_LIMIT', '--env', 'WORLDWEAVER_TRUST_PROXY',
		'--cap-drop', 'ALL',
		'--security-opt', 'no-new-privileges',
		'--network', 'none',
		'--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
		'--volume', '/var/run/docker.sock:/var/run/docker.sock',
		'--volume', `${root}:${root}`,
		image,
		'sh', '-euc', script
	];
}

/** Image of the running worldweaver container; helpers reuse it for its docker CLI. */
export async function currentWorldweaverImage(execute: ProcessRunner, code: 'UPDATE_FAILED' | 'DEPLOYMENT_SETTINGS_FAILED'): Promise<string> {
	const result = await execute({ executable: 'docker', args: ['inspect', '--format', '{{.Config.Image}}', 'worldweaver'], timeoutMs: 30_000 });
	const image = result.stdout.trim();
	if (result.exitCode !== 0 || !image || /\s/.test(image)) throw new WorldweaverError(code, 'Could not determine the current Worldweaver image');
	return image;
}

export function makeHttpsSettingsApplyArgs(
	root: string,
	settings: HttpsDeploymentSettings,
	envFile: string,
	image: string,
	uid = process.env.WORLDWEAVER_UID ?? '1000',
	gid = process.env.WORLDWEAVER_GID ?? '1000',
	dockerGid = dockerSocketGid(),
	removeHttps = true
): string[] {
	const commands = [composeCommand(makeHttpsComposeConfigArgs(root, settings, envFile))];
	if (!settings.enabled && removeHttps) commands.push(composeCommand(makeHttpsComposeRemoveArgs(root, envFile)));
	commands.push(composeCommand(makeHttpsComposeUpArgs(root, settings, envFile)));
	// Commit the staged files only once the deployment is running with them.
	commands.push(
		`mv -f ${shellQuote(envFile)} ${shellQuote(envPath(root))}`,
		`mv -f ${shellQuote(join(root, PENDING_SETTINGS_FILE))} ${shellQuote(settingsPath(root))}`
	);
	const script = helperScript(statusPath(root), commands,
		'{"state":"failed","message":"HTTPS settings apply failed."}',
		'{"state":"complete","message":"HTTPS settings applied."}');
	return helperRunArgs(APPLY_HELPER, root, image, script, uid, gid, dockerGid);
}

function assertComposeAssets(root: string, needsHttps: boolean): void {
	for (const file of ['compose.yaml', ...(needsHttps ? ['compose.https.yaml', 'nginx.https.conf'] : [])]) {
		if (!existsSync(join(root, file))) {
			throw new WorldweaverError('DEPLOYMENT_SETTINGS_FAILED', `${file} was not found in the Worldweaver installation directory`);
		}
	}
}

async function runChecked(args: string[], execute: ProcessRunner): Promise<void> {
	const result = await execute({ executable: 'docker', args, timeoutMs: 600_000 });
	if (result.exitCode !== 0) {
		const output = result.stderr || result.stdout || 'Docker Compose command failed';
		const message = args.includes('https') || args.includes('compose.https.yaml')
			? `${output} HTTPS mode requires a Docker Compose plugin with !reset merge support.`
			: output;
		throw new WorldweaverError('DEPLOYMENT_SETTINGS_FAILED', message);
	}
}

export async function performHttpsSettingsApply(root: string, settings: HttpsDeploymentSettings, execute: ProcessRunner = runProcess): Promise<void> {
	const startedAt = new Date().toISOString();
	const normalized = normalizeHttpsSettings(settings);
	const current = readHttpsSettings(root);
	assertComposeAssets(root, normalized.enabled || current.enabled);
	const envFile = writeHttpsComposeEnv(root, normalized);
	try {
		writeStatus(root, { state: 'applying', message: 'Validating HTTPS deployment settings…', startedAt });
		await runChecked(makeHttpsComposeConfigArgs(root, normalized, envFile), execute);
		if (!normalized.enabled && current.enabled) await runChecked(makeHttpsComposeRemoveArgs(root, envFile), execute);
		await runChecked(makeHttpsComposeUpArgs(root, normalized, envFile), execute);
		writeStatus(root, { state: 'complete', message: 'HTTPS settings applied.', startedAt, finishedAt: new Date().toISOString() });
	} catch (error) {
		writeStatus(root, {
			state: 'failed',
			message: error instanceof Error ? error.message : 'HTTPS settings could not be applied.',
			startedAt,
			finishedAt: new Date().toISOString()
		});
		throw error;
	}
}

async function launchHttpsSettingsApply(root: string, settings: HttpsDeploymentSettings, envFile: string, execute: ProcessRunner, removeHttps: boolean): Promise<void> {
	try {
		const image = await currentWorldweaverImage(execute, 'DEPLOYMENT_SETTINGS_FAILED');
		const result = await execute({ executable: 'docker', args: makeHttpsSettingsApplyArgs(root, settings, envFile, image, undefined, undefined, undefined, removeHttps), timeoutMs: 30_000 });
		if (result.exitCode !== 0) throw new WorldweaverError('DEPLOYMENT_SETTINGS_FAILED', result.stderr || result.stdout || 'Could not start the HTTPS settings apply job');
	} catch (error) {
		writeStatus(root, {
			state: 'failed',
			message: error instanceof Error ? error.message : 'HTTPS settings could not be applied.',
			finishedAt: new Date().toISOString()
		});
	}
}

export function requestHttpsSettingsApply(root: string, settings: HttpsDeploymentSettings, execute: ProcessRunner = runProcess): HttpsSettingsApplyStatus {
	if (process.env.WORLDWEAVER_DEV_MODE === '1') {
		throw new WorldweaverError('DEPLOYMENT_SETTINGS_FAILED', 'LAN HTTPS settings require a production Docker deployment; compose.dev.yaml is HTTP-only');
	}
	if (!existsSync(join(root, 'compose.yaml'))) {
		const message = process.env.NODE_ENV === 'development'
			? 'LAN HTTPS settings require a production Docker deployment; compose.dev.yaml is HTTP-only'
			: 'Worldweaver Compose file was not found';
		throw new WorldweaverError('DEPLOYMENT_SETTINGS_FAILED', message);
	}
	const normalized = normalizeHttpsSettings(settings);
	const currentSettings = readHttpsSettings(root);
	assertComposeAssets(root, normalized.enabled || currentSettings.enabled);
	const current = readHttpsSettingsApplyStatus(root);
	if (current.state === 'applying') throw new WorldweaverError('DEPLOYMENT_SETTINGS_IN_PROGRESS', 'HTTPS settings are already being applied.');

	const startedAt = new Date().toISOString();
	writeHttpsSettings(root, normalized, join(root, PENDING_SETTINGS_FILE));
	const envFile = writeHttpsComposeEnv(root, normalized, process.env, join(root, PENDING_ENV_FILE));
	const status: HttpsSettingsApplyStatus = { state: 'applying', message: 'Starting HTTPS settings apply…', startedAt };
	writeStatus(root, status);
	setTimeout(() => { void launchHttpsSettingsApply(root, normalized, envFile, execute, currentSettings.enabled); }, 0);
	return status;
}

/** Startup recovery: an 'applying' status with no live apply helper can never finish. */
export async function reconcileHttpsSettingsApplyStatus(root: string, execute: ProcessRunner = runProcess): Promise<void> {
	if (readHttpsSettingsApplyStatus(root).state !== 'applying') return;
	const helpers = await execute({ executable: 'docker', args: ['ps', '--quiet', '--filter', `label=worldweaver.helper=${APPLY_HELPER}`], timeoutMs: 30_000 })
		.catch(() => undefined);
	// The new worldweaver boots while the helper is still finishing; it writes the final status.
	if (helpers?.exitCode === 0 && helpers.stdout.trim()) return;
	const status = readHttpsSettingsApplyStatus(root);
	if (status.state !== 'applying') return;
	writeStatus(root, { ...status, state: 'failed', message: 'HTTPS settings apply was interrupted. Try again.', finishedAt: new Date().toISOString() });
}
