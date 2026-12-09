<script lang="ts">
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import { ArrowLeft } from '@lucide/svelte';
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import * as Card from '$lib/components/ui/card';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import * as Select from '$lib/components/ui/select';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Badge } from '$lib/components/ui/badge';
	import { Package, Search as SearchIcon } from '@lucide/svelte';
	import { isCurrentVersionsResponse, sourceKey, type InstallSource } from '$lib/client/modpack-source';

	type Platform = 'all' | 'modrinth' | 'curseforge' | 'ftb';
	type Result = { modpackIndexId?: string; modpackIndexUrl?: string; installSources: InstallSource[]; title: string; description: string; versions: string[]; iconUrl?: string; author?: string };
	type Version = { versionId: string; versionNumber: string; releaseDate: string; gameVersions: string[]; loader: string | null };

	const labels: Record<Platform, string> = { all: 'All platforms', modrinth: 'Modrinth', curseforge: 'CurseForge', ftb: 'FTB' };
	const draftKeys = ['displayName', 'slug', 'minecraftVersion', 'javaVersion', 'memoryMb', 'initMemoryMb', 'cpuLimit', 'port', 'onlineMode', 'whitelistEnabled'];
	let platform = $state<Platform>((page.url.searchParams.get('platform') as Platform) || 'all');
	let query = $state(page.url.searchParams.get('q') ?? '');
	let urlInput = $state(page.url.searchParams.get('url')?.trim() ?? '');
	let offset = $state(Number(page.url.searchParams.get('offset') ?? 0) || 0);
	let results = $state<Result[]>([]);
	let totalHits = $state(0);
	let hasNextPage = $state(false);
	let discoverySource = $state<'modpack-index' | 'provider-fallback'>('modpack-index');
	let loading = $state(false);
	let error = $state<string | null>(null);
	let platformErrors = $state<Record<string, string>>({});
	let selected = $state<Result | null>(null);
	let selectedSource = $state<InstallSource | null>(null);
	let selectedSourceKey = $state('');
	let releaseDialogOpen = $state(false);
	let versions = $state<Version[]>([]);
	let selectedVersionId = $state('');
	let selectedVersion = $derived(versions.find((version) => version.versionId === selectedVersionId) ?? null);
	let versionsLoading = $state(false);
	let versionsError = $state<string | null>(null);
	let searchController: AbortController | null = null;
	let urlResolutionController: AbortController | null = null;
	let urlResolutionRequest = 0;
	let versionsController: AbortController | null = null;
	let versionsRequest = 0;
	let urlLoading = $state(false);

	function sourceName(source: InstallSource): string {
		return labels[source.platform];
	}

	function withDraft(params: URLSearchParams): URLSearchParams {
		for (const key of draftKeys) {
			const value = page.url.searchParams.get(key);
			if (value !== null) params.set(key, value);
		}
		return params;
	}

	function createPageHref(): string {
		return `/shards/new?${withDraft(new URLSearchParams({ driver: 'minecraft.modpack' }))}`;
	}

	function clearSelection() {
		urlResolutionRequest++;
		urlResolutionController?.abort();
		versionsController?.abort();
		releaseDialogOpen = false;
		selected = null;
		selectedSource = null;
		selectedSourceKey = '';
		versions = [];
		selectedVersionId = '';
		versionsError = null;
	}

	async function resolveUrl(raw: string) {
		searchController?.abort();
		clearSelection();
		urlResolutionController?.abort();
		const controller = new AbortController();
		urlResolutionController = controller;
		const request = ++urlResolutionRequest;
		urlLoading = true;
		error = null;
		results = [];
		try {
			const params = new URLSearchParams({ url: raw });
			const response = await fetch(`/shards/new/modpacks/resolve?${params}`, { signal: controller.signal });
			const body = await response.json();
			if (!response.ok) throw new Error(body.message ?? 'Could not resolve modpack URL');
			if (request !== urlResolutionRequest) return;
			const result: Result = { title: body.title, description: '', versions: [], installSources: [body.installSource] };
			results = [result];
			totalHits = 1;
			hasNextPage = false;
			discoverySource = 'modpack-index';
			selected = result;
			releaseDialogOpen = true;
			chooseSource(body.installSource);
		} catch (cause) {
			if ((cause as Error).name !== 'AbortError' && request === urlResolutionRequest) {
				error = cause instanceof Error ? cause.message : 'Could not resolve modpack URL';
				results = [];
			}
		} finally {
			if (request === urlResolutionRequest) urlLoading = false;
		}
	}

	async function search(nextOffset = offset) {
		if (!query.trim() || loading || urlLoading) return;
		urlInput = '';
		searchController?.abort();
		searchController = new AbortController();
		loading = true;
		error = null;
		platformErrors = {};
		discoverySource = 'modpack-index';
		clearSelection();
		try {
			const params = withDraft(new URLSearchParams({ platform, q: query.trim(), offset: String(nextOffset), limit: '12' }));
			await goto(`/shards/new/modpacks?${params}`, { replaceState: true, keepFocus: true, noScroll: true });
			const response = await fetch(`/shards/new/modrinth/search?${params}`, { signal: searchController.signal });
			const body = await response.json();
			if (!response.ok) throw new Error(body.message ?? 'Search failed');
			results = body.results ?? [];
			totalHits = body.totalHits ?? results.length;
			hasNextPage = Boolean(body.hasNextPage);
			offset = body.offset ?? nextOffset;
			discoverySource = body.discoverySource ?? 'modpack-index';
			platformErrors = body.errors ?? {};
		} catch (cause) {
			if ((cause as Error).name !== 'AbortError') {
				error = cause instanceof Error ? cause.message : 'Search failed';
				results = [];
				hasNextPage = false;
			}
		} finally {
			loading = false;
		}
	}

	async function loadVersions(source: InstallSource) {
		versionsController?.abort();
		const controller = new AbortController();
		versionsController = controller;
		const request = ++versionsRequest;
		versions = [];
		selectedVersionId = '';
		versionsError = null;
		versionsLoading = true;
		try {
			const params = new URLSearchParams({ platform: source.platform, project: source.projectId });
			const response = await fetch(`/shards/new/modrinth/versions?${params}`, { signal: controller.signal });
			const body = await response.json();
			if (!response.ok) throw new Error(body.message ?? 'Could not load versions');
			if (!isCurrentVersionsResponse(request, versionsRequest, source, selectedSource)) return;
			versions = body;
		} catch (cause) {
			if ((cause as Error).name !== 'AbortError' && request === versionsRequest) {
				versionsError = cause instanceof Error ? cause.message : 'Could not load versions';
			}
		} finally {
			if (request === versionsRequest) versionsLoading = false;
		}
	}

	function chooseSource(source: InstallSource) {
		if (!selected) return;
		selectedSource = source;
		selectedSourceKey = sourceKey(source);
		selectedVersionId = '';
		void loadVersions(source);
	}

	function chooseSourceFromInput(key: string | undefined) {
		const source = selected?.installSources.find((item) => sourceKey(item) === key);
		if (source) chooseSource(source);
	}

	function chooseResult(result: Result) {
		clearSelection();
		selected = result;
		releaseDialogOpen = true;
		if (result.installSources.length === 1) chooseSource(result.installSources[0]);
	}

	function chooseVersionFromInput(value: string | undefined) {
		selectedVersionId = value ?? '';
	}

	async function useVersion(version: Version) {
		if (!selected || !selectedSource) return;
		const source = selectedSource;
		const params = new URLSearchParams({
			driver: 'minecraft.modpack',
			modpackPlatform: source.platform,
			modpackProjectId: source.projectId,
			modpackSlug: source.projectSlug,
			modpackTitle: selected.title,
			modpackIconUrl: selected.iconUrl ?? '',
			modpackVersionId: version.versionId,
			modpackVersionNumber: version.versionNumber
		});
		if (source.platform === 'curseforge') {
			params.set('curseforgeProjectId', source.projectId);
			params.set('curseforgeSlug', source.projectSlug);
			params.set('curseforgeFileId', version.versionId);
		}
		if (source.platform === 'ftb') {
			params.set('ftbModpackId', source.projectId);
			params.set('ftbVersionId', version.versionId);
		}
		withDraft(params);
		releaseDialogOpen = false;
		await goto(`/shards/new?${params}`);
	}

	function formatDate(value: string): string {
		if (!value) return 'Date unavailable';
		const date = new Date(value);
		return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleDateString();
	}

	onMount(() => {
		if (urlInput) void resolveUrl(urlInput);
		else if (query.trim()) void search(offset);
	});
</script>

<svelte:head><title>Choose Modpack · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-5xl p-4 sm:p-6">
	<a href={createPageHref()} class="mb-4 inline-flex items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground"><ArrowLeft class="size-3.5" aria-hidden="true" />Back to new server</a>
	<div class="mb-6">
		<p class="text-sm font-medium text-muted-foreground">New server</p>
		<h1 class="text-3xl font-bold tracking-tight">Choose a modpack</h1>
		<p class="mt-2 max-w-2xl text-muted-foreground">Search supported modpack sources or paste a project URL. Choose an exact release, then finish configuring your shard.</p>
	</div>

	<Card.Root>
		<Card.Content class="flex flex-col gap-4">
			<p class="text-xs text-muted-foreground">Supported install platforms: Modrinth, CurseForge, and FTB. Platform filters are optional.</p>
			<nav aria-label="Optional modpack platform filter" class="flex flex-wrap gap-2">
				{#each Object.keys(labels) as item}
					<button type="button" aria-pressed={platform === item} class="rounded-4xl border px-3 py-1.5 text-sm transition-colors duration-150 hover:bg-muted aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground" onclick={() => { platform = item as Platform; offset = 0; clearSelection(); if (query.trim()) void search(0); }}>{labels[item as Platform]}</button>
				{/each}
			</nav>
			<form class="flex gap-2" onsubmit={(event) => { event.preventDefault(); void search(0); }}>
				<label class="sr-only" for="modpack-search">Search modpacks</label>
				<Input id="modpack-search" bind:value={query} placeholder={`Search ${labels[platform].toLowerCase()}…`} autocomplete="off" />
				<SubmitButton disabled={urlLoading || !query.trim()} pending={loading} pendingLabel="Searching…"><SearchIcon data-icon="inline-start" />Search</SubmitButton>
			</form>
			<p class="text-xs text-muted-foreground">Results are limited to Minecraft modpacks. Modpack Index finds packs; provider APIs resolve exact releases. CurseForge search/install requires an API key configured in Settings.</p>
		</Card.Content>
	</Card.Root>

	{#if error}<div class="mt-4 flex items-center justify-between gap-3 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert"><span>{error}</span><Button size="sm" variant="outline" onclick={() => urlInput ? void resolveUrl(urlInput) : void search(offset)}>Retry</Button></div>{/if}
	{#if discoverySource === 'provider-fallback'}<p class="mt-4 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm" role="status">Modpack Index is unavailable; showing provider fallback results.</p>{/if}
	{#if Object.keys(platformErrors).length}<p class="mt-4 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm" role="status">Some catalogs could not be searched: {Object.entries(platformErrors).map(([name, message]) => `${labels[name as Platform]} — ${message}`).join('; ')}</p>{/if}
	{#if urlLoading}<p class="py-12 text-center text-sm text-muted-foreground" aria-live="polite">Resolving modpack URL…</p>{:else if loading}<p class="sr-only" role="status">Searching catalogs…</p><div class="mt-6 grid gap-3 md:grid-cols-2" aria-hidden="true">{#each Array(4) as _, index (index)}<div class="flex gap-3 rounded-2xl border p-4"><Skeleton class="size-16 shrink-0" /><div class="flex flex-1 flex-col gap-2"><Skeleton class="h-4 w-1/2" /><Skeleton class="h-3 w-1/3" /><Skeleton class="h-3 w-full" /><Skeleton class="h-3 w-4/5" /></div></div>{/each}</div>{:else if query && !results.length && !error}<div class="py-12 text-center text-sm text-muted-foreground" aria-live="polite"><p>No modpacks matched on this page.</p>{#if hasNextPage}<Button class="mt-3" variant="outline" onclick={() => search(offset + 12)}>Next page</Button>{/if}</div>{:else if results.length}
		<div class="mt-6 flex items-center justify-between text-sm text-muted-foreground"><span>{results.length} result{results.length === 1 ? '' : 's'}{totalHits > results.length ? ` · ${totalHits} matching` : ''}</span><span class="tabular-nums">Showing {offset + 1}–{offset + results.length}</span></div>
		<div class="mt-3 grid gap-3 md:grid-cols-2" aria-live="polite">
			{#each results as result, index}
				<article class="flex animate-enter gap-3 rounded-2xl border p-4 transition-colors duration-150 hover:bg-muted/30" style="--i: {index}">
					<div class="relative flex size-16 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Package size={26} />{#if result.iconUrl}<img src={result.iconUrl} alt={`${result.title} icon`} class="absolute inset-0 size-16 rounded-lg object-cover" onerror={(event) => event.currentTarget.remove()} />{/if}</div>
					<div class="min-w-0 flex-1"><div class="mb-1 flex flex-wrap items-center gap-2"><h2 class="truncate font-semibold">{result.title}</h2><Badge variant="outline">{result.installSources.map(sourceName).join(' · ')}</Badge></div><p class="text-xs text-muted-foreground">{result.author ?? result.installSources[0]?.projectSlug}</p><p class="mt-2 line-clamp-2 text-sm text-muted-foreground">{result.description || 'No description available.'}</p><p class="mt-2 text-xs text-muted-foreground">{result.versions.slice(0, 4).join(' · ') || 'Versions available after source selection'}</p><div class="mt-3 flex flex-wrap items-center gap-3"><Button size="sm" aria-label={`Choose ${result.title}`} onclick={() => chooseResult(result)}>Choose pack</Button>{#if result.modpackIndexUrl}<a href={result.modpackIndexUrl} target="_blank" rel="noreferrer" class="text-xs text-muted-foreground underline hover:no-underline">View on Modpack Index</a>{/if}</div></div>
				</article>
			{/each}
		</div>
		<div class="mt-4 flex justify-between"><Button variant="outline" disabled={offset === 0 || loading} onclick={() => search(Math.max(0, offset - 12))}>Previous</Button><Button variant="outline" disabled={!hasNextPage || loading} onclick={() => search(offset + 12)}>Next</Button></div>
	{/if}

	<Dialog.Root bind:open={releaseDialogOpen}>
		<Dialog.Content class="sm:max-w-lg">
			<Dialog.Header>
				<Dialog.Title>Choose a release</Dialog.Title>
				<Dialog.Description>{selected?.title ?? 'Choose a modpack source and release.'}</Dialog.Description>
			</Dialog.Header>

			{#if selected}
				<div class="flex flex-col gap-5">
					{#if selected.installSources.length > 1}
						<div class="flex flex-col gap-2">
							<label for="install-source" class="text-sm font-medium">Install source</label>
							<Select.Root type="single" items={selected.installSources.map((source) => ({ value: sourceKey(source), label: `${sourceName(source)} · ${source.projectSlug}` }))} bind:value={selectedSourceKey} onValueChange={chooseSourceFromInput}>
								<Select.Trigger id="install-source" class="w-full" aria-label="Install source"><Select.Value placeholder="Choose a provider…" /></Select.Trigger>
								<Select.Content>
									{#each selected.installSources as source}
										<Select.Item value={sourceKey(source)} label={`${sourceName(source)} · ${source.projectSlug}`}>{sourceName(source)} · {source.projectSlug}</Select.Item>
									{/each}
								</Select.Content>
							</Select.Root>
							<p class="text-xs text-muted-foreground">This pack is available from multiple supported platforms.</p>
						</div>
					{:else if selectedSource}
						<p class="text-sm text-muted-foreground">Install source: <span class="font-medium text-foreground">{sourceName(selectedSource)}</span> · {selectedSource.projectSlug}</p>
					{/if}

					{#if !selectedSource}
						<p class="rounded-md border border-dashed p-4 text-sm text-muted-foreground" aria-live="polite">Choose an install source to load releases.</p>
					{:else if versionsLoading}
						<p class="rounded-md border border-dashed p-4 text-sm text-muted-foreground" aria-live="polite">Loading {sourceName(selectedSource)} releases…</p>
					{:else if versionsError}
						<div class="flex items-center justify-between gap-3 rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert"><span>{versionsError}</span><Button size="sm" variant="outline" onclick={() => void loadVersions(selectedSource!)}>Retry</Button></div>
					{:else if !versions.length}
						<p class="rounded-md border border-dashed p-4 text-sm text-muted-foreground">No installable releases found on {sourceName(selectedSource)}.</p>
					{:else}
						<div class="flex flex-col gap-2">
							<label for="modpack-version" class="text-sm font-medium">Release</label>
							<Select.Root type="single" items={versions.map((version) => ({ value: version.versionId, label: `${version.versionNumber} · MC ${version.gameVersions.join(', ') || '?'} · ${formatDate(version.releaseDate)}` }))} bind:value={selectedVersionId} onValueChange={chooseVersionFromInput}>
								<Select.Trigger id="modpack-version" class="w-full" aria-label="Release"><Select.Value placeholder="Select a release…" /></Select.Trigger>
								<Select.Content>
									{#each versions as version}
										<Select.Item value={version.versionId} label={`${version.versionNumber} · MC ${version.gameVersions.join(', ') || '?'} · ${formatDate(version.releaseDate)}`}>{version.versionNumber} · MC {version.gameVersions.join(', ') || '?'} · {formatDate(version.releaseDate)}</Select.Item>
									{/each}
								</Select.Content>
							</Select.Root>
							<p class="text-xs text-muted-foreground">Newest releases appear first.</p>
						</div>
					{/if}
				</div>
			{/if}

			<Dialog.Footer>
				<Button type="button" variant="outline" onclick={() => (releaseDialogOpen = false)}>Cancel</Button>
				<Button type="button" disabled={!selectedVersion || versionsLoading} onclick={() => selectedVersion && void useVersion(selectedVersion)}>Use this release</Button>
			</Dialog.Footer>
		</Dialog.Content>
	</Dialog.Root>
</div>
