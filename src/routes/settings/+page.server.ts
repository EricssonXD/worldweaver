import { fail } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { readCurseforgeApiKey, writeCurseforgeApiKey } from '$lib/server/adapters/filesystem/curseforge-secret';
import { readWorldweaverUpdateStatus, requestWorldweaverUpdate } from '$lib/server/adapters/runtime/worldweaver-update';

function maskKey(key: string): string {
	if (key.length <= 8) return '••••••••';
	return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

export function load() {
	const key = readCurseforgeApiKey() ?? '';
	return {
		curseforgeApiKey: key ? { configured: true, preview: maskKey(key) } : { configured: false, preview: '' },
		updateStatus: readWorldweaverUpdateStatus(resolveRoot())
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
	}
};
