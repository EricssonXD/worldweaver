import { afterEach, describe, expect, it } from 'bun:test';
import { ModpackIndexCatalog } from '../../../src/lib/server/adapters/catalogs/modpack-index';

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function mockFetch(handler: typeof fetch): void {
	globalThis.fetch = handler;
}

afterEach(() => {
	globalThis.fetch = originalFetch;
});

describe('ModpackIndexCatalog', () => {
	it('maps aggregate records into canonical multi-source results', async () => {
		let request: URL | undefined;
		mockFetch((async (input) => {
			request = new URL(String(input));
			return jsonResponse({
				data: [{
					id: 42,
					name: 'Pack',
					slug: 'pack',
					summary: 'Summary',
					thumbnail_url: 'https://cdn.example/pack.png',
					page_url: 'https://www.modpackindex.com/modpack/42/pack',
					links: {
						modrinth: 'https://modrinth.com/modpack/pack',
						curseforge: 'https://www.curseforge.com/minecraft/modpacks/pack',
						'feed-the-beast': 'https://www.feed-the-beast.com/modpacks/127_pack'
					},
					modrinth_info: { project_id: 'abc123', slug: 'pack', url: 'https://modrinth.com/modpack/pack' },
					curse_info: { curse_id: 1234 },
					minecraft_versions: [{ name: '1.21.1' }, { name: '1.21.1' }]
				}],
				meta: { current_page: 1, last_page: 1, per_page: 100, total: 1 }
			});
		}) as typeof fetch);

		const page = await new ModpackIndexCatalog().searchPage('pack', { limit: 12 });
		expect(request?.searchParams.get('name')).toBe('pack');
		expect(request?.searchParams.get('limit')).toBe('100');
		expect(page).toMatchObject({ totalHits: 1, hasNextPage: false });
		expect(page.results[0]).toMatchObject({
		modpackIndexId: '42',
		modpackIndexUrl: 'https://www.modpackindex.com/modpack/42/pack',
		title: 'Pack',
		versions: ['1.21.1'],
		installSources: [
			{ platform: 'modrinth', projectId: 'abc123' },
			{ platform: 'curseforge', projectId: '1234' },
			{ platform: 'ftb', projectId: '127' }
		]
		});
	});

	it('scans later bounded pages for a platform filter', async () => {
		const pages: Record<string, unknown> = {
			'1': { data: [{ id: 1, name: 'Curse pack', slug: 'curse-pack', curse_info: { curse_id: 10 }, links: { curseforge: 'https://curseforge.com/minecraft/modpacks/curse-pack' } }], meta: { current_page: 1, last_page: 2, per_page: 100, total: 2 }, links: { next: 'https://www.modpackindex.com/api/v1/modpacks?page=2' } },
			'2': { data: [{ id: 2, name: 'Modrinth pack', slug: 'modrinth-pack', modrinth_info: { project_id: 'mr-2', slug: 'modrinth-pack' }, links: { modrinth: 'https://modrinth.com/modpack/modrinth-pack' } }], meta: { current_page: 2, last_page: 2, per_page: 100, total: 2 }, links: { next: null } }
		};
		mockFetch((async (input) => jsonResponse(pages[new URL(String(input)).searchParams.get('page') ?? '1'])) as typeof fetch);

		const page = await new ModpackIndexCatalog().searchPage('pack', { platform: 'modrinth', limit: 12 });
		expect(page.totalHits).toBe(1);
		expect(page.results[0].installSources[0]).toMatchObject({ platform: 'modrinth', projectId: 'mr-2' });
	});

	it('treats a valid empty response as an authoritative empty page', async () => {
		mockFetch((async () => jsonResponse({ data: [], meta: { current_page: 1, last_page: 1, total: 0 } })) as typeof fetch);
		await expect(new ModpackIndexCatalog().searchPage('missing')).resolves.toMatchObject({ results: [], totalHits: 0, hasNextPage: false });
	});

	it('rejects malformed responses and upstream failures', async () => {
		mockFetch((async () => jsonResponse({ nope: true })) as typeof fetch);
		await expect(new ModpackIndexCatalog().searchPage('pack')).rejects.toMatchObject({ code: 'CATALOG_RESPONSE_INVALID' });

		mockFetch((async () => jsonResponse({ error: 'down' }, 503)) as typeof fetch);
		await expect(new ModpackIndexCatalog().searchPage('pack')).rejects.toMatchObject({ code: 'CATALOG_UNAVAILABLE' });
	});
});
