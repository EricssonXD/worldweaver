import { json } from '@sveltejs/kit';
import { checkWorldweaverRelease } from '$lib/server/adapters/runtime/worldweaver-release';

export async function GET() {
	return json(await checkWorldweaverRelease(process.env.WORLDWEAVER_VERSION ?? 'unknown'), { headers: { 'cache-control': 'no-store' } });
}
