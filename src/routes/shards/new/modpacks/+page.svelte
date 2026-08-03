<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Badge } from '$lib/components/ui/badge';
	import { Package, Search as SearchIcon } from '@lucide/svelte';

	type Platform = 'all' | 'modrinth' | 'curseforge' | 'ftb';
	type Result = { platform: Exclude<Platform, 'all'>; projectId: string; projectSlug: string; title: string; description: string; versions: string[]; iconUrl?: string; author?: string };
	type Version = { versionId: string; versionNumber: string; releaseDate: string; gameVersions: string[]; loader: string | null };

	const labels: Record<Platform, string> = { all: 'All platforms', modrinth: 'Modrinth', curseforge: 'CurseForge', ftb: 'FTB' };
	let platform = $state<Platform>((page.url.searchParams.get('platform') as Platform) || 'all');
	let query = $state(page.url.searchParams.get('q') ?? '');
	let offset = $state(Number(page.url.searchParams.get('offset') ?? 0) || 0);
	let results = $state<Result[]>([]);
	let totalHits = $state(0);
	let loading = $state(false);
	let error = $state<string | null>(null);
	let platformErrors = $state<Record<string, string>>({});
	let selected = $state<Result | null>(null);
	let versions = $state<Version[]>([]);
	let versionsLoading = $state(false);
	let versionsError = $state<string | null>(null);
	let searchController: AbortController | null = null;

	async function search(nextOffset = offset) {
		if (!query.trim() || loading) return;
		searchController?.abort();
		searchController = new AbortController();
		loading = true;
		error = null;
		platformErrors = {};
		selected = null;
		versions = [];
		try {
			const params = new URLSearchParams({ platform, q: query.trim(), offset: String(nextOffset), limit: '12' });
			await goto(`/shards/new/modpacks?${params}`, { replaceState: true, keepFocus: true, noScroll: true });
			const response = await fetch(`/shards/new/modrinth/search?${params}`, { signal: searchController.signal });
			const body = await response.json();
			if (!response.ok) throw new Error(body.message ?? 'Search failed');
			results = (body.results ?? []).map((result: Omit<Result, 'platform'> & { platform?: Result['platform'] }) => ({ ...result, platform: result.platform ?? 'modrinth' }));
			totalHits = body.totalHits ?? results.length;
			offset = body.offset ?? nextOffset;
			platformErrors = body.errors ?? {};
		} catch (cause) {
			if ((cause as Error).name !== 'AbortError') {
				error = cause instanceof Error ? cause.message : 'Search failed';
				results = [];
			}
		} finally {
			loading = false;
		}
	}

	async function chooseResult(result: Result) {
		selected = result;
		versions = [];
		versionsError = null;
		versionsLoading = true;
		try {
			const params = new URLSearchParams({ platform: result.platform, project: result.projectId });
			const response = await fetch(`/shards/new/modrinth/versions?${params}`);
			const body = await response.json();
			if (!response.ok) throw new Error(body.message ?? 'Could not load versions');
			versions = body;
		} catch (cause) {
			versionsError = cause instanceof Error ? cause.message : 'Could not load versions';
		} finally {
			versionsLoading = false;
		}
	}

	async function useVersion(version: Version) {
		if (!selected) return;
		const driver = selected.platform === 'modrinth' ? 'minecraft.modrinth' : selected.platform === 'curseforge' ? 'minecraft.curseforge' : 'minecraft.ftb';
		const params = new URLSearchParams({
			driver,
			modpackPlatform: selected.platform,
			modpackProjectId: selected.platform === 'modrinth' ? selected.projectId : selected.platform === 'curseforge' ? selected.projectId : selected.projectId,
			modpackSlug: selected.projectSlug,
			modpackTitle: selected.title,
			modpackIconUrl: selected.iconUrl ?? '',
			modpackVersionId: version.versionId,
			modpackVersionNumber: version.versionNumber
		});
		if (selected.platform === 'curseforge') params.set('curseforgeProjectId', selected.projectId);
		if (selected.platform === 'curseforge') params.set('curseforgeSlug', selected.projectSlug);
		if (selected.platform === 'curseforge') params.set('curseforgeFileId', version.versionId);
		if (selected.platform === 'ftb') params.set('ftbModpackId', selected.projectId);
		if (selected.platform === 'ftb') params.set('ftbVersionId', version.versionId);
		await goto(`/shards/new?${params}`);
	}

	function formatDate(value: string): string {
		if (!value) return 'Date unavailable';
		const date = new Date(value);
		return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleDateString();
	}

	onMount(() => {
		if (query.trim()) void search(offset);
	});
</script>

<svelte:head><title>Choose Modpack · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-5xl p-6">
	<a href="/shards/new" class="mb-4 inline-block text-sm text-muted-foreground hover:underline">&larr; Back to shard creation</a>
	<div class="mb-6">
		<p class="text-sm font-medium text-primary">Create Minecraft Shard</p>
		<h1 class="text-3xl font-bold tracking-tight">Choose a modpack</h1>
		<p class="mt-2 max-w-2xl text-muted-foreground">Search supported catalogs, choose the exact release, then finish configuring your shard.</p>
	</div>

	<Card.Root>
		<Card.Content class="space-y-4 pt-6">
			<nav aria-label="Modpack platforms" class="flex flex-wrap gap-2">
				{#each Object.keys(labels) as item}
					<button type="button" class="rounded-md border px-3 py-1.5 text-sm transition-colors hover:bg-muted" class:bg-primary={platform === item} class:text-primary-foreground={platform === item} onclick={() => { platform = item as Platform; offset = 0; if (query.trim()) void search(0); }}>{labels[item as Platform]}</button>
				{/each}
			</nav>
			<form class="flex gap-2" onsubmit={(event) => { event.preventDefault(); void search(0); }}>
				<label class="sr-only" for="modpack-search">Search modpacks</label>
				<Input id="modpack-search" bind:value={query} placeholder={`Search ${labels[platform].toLowerCase()}...`} autocomplete="off" />
				<Button type="submit" disabled={loading || !query.trim()} data-icon="inline-start"><SearchIcon size={15} />{loading ? 'Searching…' : 'Search'}</Button>
			</form>
			<p class="text-xs text-muted-foreground">Results are limited to Minecraft modpacks. Platform-specific credentials may be required.</p>
		</Card.Content>
	</Card.Root>

	{#if error}<p class="mt-4 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{error}</p>{/if}
	{#if Object.keys(platformErrors).length}<p class="mt-4 rounded-md border border-yellow-500/30 bg-yellow-500/10 p-3 text-sm" role="status">Some catalogs could not be searched: {Object.entries(platformErrors).map(([name, message]) => `${labels[name as Platform]} — ${message}`).join('; ')}</p>{/if}
	{#if loading}<p class="py-12 text-center text-sm text-muted-foreground" aria-live="polite">Searching catalogs…</p>{:else if query && !results.length && !error}<p class="py-12 text-center text-sm text-muted-foreground">No modpacks matched “{query}”.</p>{:else if results.length}
		<div class="mt-6 flex items-center justify-between text-sm text-muted-foreground"><span>{totalHits} result{totalHits === 1 ? '' : 's'}</span><span>Showing {offset + 1}–{Math.min(offset + results.length, totalHits)}</span></div>
		<div class="mt-3 grid gap-3 md:grid-cols-2">
			{#each results as result}
				<article class="flex gap-3 rounded-lg border p-4 transition-colors hover:bg-muted/30">
					<div class="relative flex size-16 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Package size={26} />{#if result.iconUrl}<img src={result.iconUrl} alt={`${result.title} icon`} class="absolute inset-0 size-16 rounded-lg object-cover" onerror={(event) => event.currentTarget.remove()} />{/if}</div>
					<div class="min-w-0 flex-1"><div class="mb-1 flex flex-wrap items-center gap-2"><h2 class="truncate font-semibold">{result.title}</h2><Badge variant="outline">{labels[result.platform]}</Badge></div><p class="text-xs text-muted-foreground">{result.author ?? result.projectSlug}</p><p class="mt-2 line-clamp-2 text-sm text-muted-foreground">{result.description || 'No description available.'}</p><p class="mt-2 text-xs text-muted-foreground">{result.versions.slice(0, 4).join(' · ') || 'Versions available after selection'}</p><Button class="mt-3" size="sm" onclick={() => chooseResult(result)}>Choose pack</Button></div>
				</article>
			{/each}
		</div>
		<div class="mt-4 flex justify-between"><Button variant="outline" disabled={offset === 0 || loading} onclick={() => search(Math.max(0, offset - 12))}>Previous</Button><Button variant="outline" disabled={offset + results.length >= totalHits || loading} onclick={() => search(offset + 12)}>Next</Button></div>
	{/if}

	{#if selected}
		<Card.Root class="mt-6">
			<Card.Header><Card.Title>Choose a release</Card.Title><Card.Description>{selected.title} · {labels[selected.platform]}</Card.Description></Card.Header>
			<Card.Content>
				{#if versionsLoading}<p class="text-sm text-muted-foreground" aria-live="polite">Loading releases…</p>{:else if versionsError}<p class="rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">{versionsError}</p>{:else if !versions.length}<p class="text-sm text-muted-foreground">No installable releases found.</p>{:else}<div class="divide-y rounded-md border">{#each versions as version}<div class="flex flex-wrap items-center justify-between gap-3 p-3"><div><p class="font-medium">{version.versionNumber}</p><p class="text-xs text-muted-foreground">MC {version.gameVersions.join(', ') || '?'} · {version.loader ?? 'loader in pack'} · {formatDate(version.releaseDate)}</p></div><Button size="sm" onclick={() => useVersion(version)}>Use this release</Button></div>{/each}</div>{/if}
			</Card.Content>
		</Card.Root>
	{/if}
</div>
