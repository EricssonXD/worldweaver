import { fail } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { readCurseforgeApiKey, writeCurseforgeApiKey } from '$lib/server/adapters/filesystem/curseforge-secret';
import { readWorldweaverUpdateStatus, requestWorldweaverUpdate } from '$lib/server/adapters/runtime/worldweaver-update';
import { readHttpsSettings, readHttpsSettingsApplyStatus, requestHttpsSettingsApply } from '$lib/server/adapters/runtime/https-settings';
import { effectiveTimeZone, readTimeZoneSettings, writeTimeZoneSettings } from '$lib/server/adapters/filesystem/timezone';
import { applyTimeZoneToShards, listRunningShardsWithTimeZone } from '$lib/server/use-cases/shards/apply-timezone';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { DockerCliRuntime } from '$lib/server/adapters/runtime/docker-cli';
import { getAppServices } from '$lib/server/composition';
import { normalizeHttpsSettings, type HttpsDeploymentSettings } from '$lib/shared/https-settings';

function maskKey(key: string): string {
	if (key.length <= 8) return '••••••••';
	return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

export async function load() {
	const key = readCurseforgeApiKey() ?? '';
	const root = resolveRoot();
	const runningShards = await listRunningShardsWithTimeZone({
		root,
		db: getDatabaseSync(root),
		runtime: new DockerCliRuntime()
	});
	return {
		curseforgeApiKey: key ? { configured: true, preview: maskKey(key) } : { configured: false, preview: '' },
		version: process.env.WORLDWEAVER_VERSION ?? 'unknown',
		updateStatus: readWorldweaverUpdateStatus(root),
		timeZone: {
			...readTimeZoneSettings(root),
			effective: effectiveTimeZone(root),
			choices: Intl.supportedValuesOf('timeZone'),
			runningShards
		},
		httpsSettings: readHttpsSettings(root),
		httpsSettingsApply: readHttpsSettingsApplyStatus(root)
	};
}

export const actions = {
	save: async ({ request }) => {
		const data = await request.formData();
		const key = String(data.get('curseforgeApiKey') ?? '').trim();
		if (key.length > 512) return fail(400, { message: 'CurseForge API key is too long' });
		writeCurseforgeApiKey(resolveRoot(), key || null);
		return { success: true, configured: Boolean(key), preview: key ? maskKey(key) : '' };
	},
	// Blank clears the override and falls back to the detected zone.
	// Guard: running servers are only restarted when applyMode is explicitly 'restart'.
	saveTimeZone: async ({ request }) => {
		const data = await request.formData();
		const value = String(data.get('timeZone') ?? '').trim();
		const applyMode = data.get('applyMode') === 'restart' ? 'restart' : 'defer';
		const root = resolveRoot();
		try {
			writeTimeZoneSettings(root, { override: value || null });
		} catch (error) {
			return fail(400, { message: error instanceof Error ? error.message : 'Invalid timezone' });
		}
		const services = getAppServices();
		const effective = effectiveTimeZone(root);
		const applied = await applyTimeZoneToShards({
			root,
			timeZone: effective,
			db: getDatabaseSync(root),
			runtime: new DockerCliRuntime(),
			driverFor: (name) => services.drivers.get(name),
			restartRunning: applyMode === 'restart'
		});
		return { success: true, effectiveTimeZone: effective, applyMode, timeZoneApplied: applied };
	},
	// Reported by the browser on page load; the app often runs in a UTC container, so its own zone is a poor default.
	detectTimeZone: async ({ request }) => {
		const value = String((await request.formData()).get('timeZone') ?? '').trim();
		try {
			writeTimeZoneSettings(resolveRoot(), { detected: value });
		} catch (error) {
			return fail(400, { message: error instanceof Error ? error.message : 'Invalid timezone' });
		}
		return { success: true };
	},
	update: async () => {
		try {
			return { success: true, updateStatus: requestWorldweaverUpdate(resolveRoot()) };
		} catch (error) {
			return fail(409, { message: error instanceof Error ? error.message : 'Could not start the Worldweaver update' });
		}
	},
	saveHttps: async ({ request }) => {
		const data = await request.formData();
		let settings: HttpsDeploymentSettings;
		try {
			settings = normalizeHttpsSettings({
				enabled: data.get('httpsEnabled') === 'on',
				host: String(data.get('httpsHost') ?? ''),
				bind: '0.0.0.0',
				origin: String(data.get('httpsOrigin') ?? ''),
				origins: String(data.get('httpsOrigins') ?? '')
			});
		} catch (error) {
			return fail(400, { message: error instanceof Error ? error.message : 'HTTPS settings are invalid' });
		}
		try {
			return {
				success: true,
				httpsSettings: settings,
				httpsSettingsApply: requestHttpsSettingsApply(resolveRoot(), settings)
			};
		} catch (error) {
			return fail(409, { message: error instanceof Error ? error.message : 'Could not apply HTTPS settings' });
		}
	}
};
