import { fail } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { readCurseforgeApiKey, writeCurseforgeApiKey } from '$lib/server/adapters/filesystem/curseforge-secret';
import { readWorldweaverUpdateStatus, requestWorldweaverUpdate } from '$lib/server/adapters/runtime/worldweaver-update';
import { readHttpsSettings, readHttpsSettingsApplyStatus, requestHttpsSettingsApply } from '$lib/server/adapters/runtime/https-settings';
import { normalizeHttpsSettings, type HttpsDeploymentSettings } from '$lib/shared/https-settings';

function maskKey(key: string): string {
	if (key.length <= 8) return '••••••••';
	return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

export function load() {
	const key = readCurseforgeApiKey() ?? '';
	const root = resolveRoot();
	return {
		curseforgeApiKey: key ? { configured: true, preview: maskKey(key) } : { configured: false, preview: '' },
		version: process.env.WORLDWEAVER_VERSION ?? 'unknown',
		updateStatus: readWorldweaverUpdateStatus(root),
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
