import { fail } from '@sveltejs/kit';
import { getDatabaseSync } from '$lib/server/adapters/persistence/database';
import { getSettings, updateSettings } from '$lib/server/adapters/persistence/settings-store';

function maskKey(key: string): string {
	if (key.length <= 8) return '••••••••';
	return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

export function load() {
	const settings = getSettings(getDatabaseSync());
	const key = settings.curseforge_api_key?.trim() || process.env.CF_API_KEY?.trim() || '';
	return { curseforgeApiKey: key ? { configured: true, preview: maskKey(key) } : { configured: false, preview: '' } };
}

export const actions = {
	default: async ({ request }) => {
		const data = await request.formData();
		const key = String(data.get('curseforgeApiKey') ?? '').trim();
		if (key.length > 512) return fail(400, { message: 'CurseForge API key is too long' });
		updateSettings(getDatabaseSync(), { curseforge_api_key: key || null });
		return { success: true, configured: Boolean(key), preview: key ? maskKey(key) : '' };
	}
};
