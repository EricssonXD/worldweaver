import { json } from '@sveltejs/kit';
import { resolveRoot } from '$lib/server/adapters/filesystem/root';
import { readWorldweaverUpdateStatus } from '$lib/server/adapters/runtime/worldweaver-update';

export function GET() {
	return json(readWorldweaverUpdateStatus(resolveRoot()), { headers: { 'cache-control': 'no-store' } });
}
