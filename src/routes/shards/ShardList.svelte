<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { enhance } from '$app/forms';
	import { untrack } from 'svelte';
	import { Activity, AlertTriangle, ArrowUpRight, Cpu, HardDrive, Plus, Server, Users } from '@lucide/svelte';
	import ShardStatus from '$lib/components/shard-status.svelte';
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { FormPending } from '$lib/client/form-pending.svelte';
	import { confirmDialog } from '$lib/client/confirm.svelte';
	import { getCachedStats, cacheStats, clearCachedStats, type UsageStats } from '$lib/client/stats-cache';
	import { createVisibleQueue } from '$lib/client/visible-queue';

	import { Skeleton } from '$lib/components/ui/skeleton';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { buttonVariants } from '$lib/components/ui/button';
	import { ArrowUpDown } from '@lucide/svelte';
	import { sortByName, sortByRecentlyRunning } from '$lib/shard-sort';
	import type { PageData } from './$types';
	let { data, ownerId, pendingRuntime = false }: { data: Omit<Awaited<PageData['dashboard']>, 'reconcile'> & { reconcile: Awaited<PageData['dashboard']>['reconcile'] | null }; ownerId: number | undefined; pendingRuntime?: boolean } = $props();
	let { shards: unsorted = [], reconcile } = $derived(data);
	let sortBy = $state<'recent' | 'name'>('recent');
	let shards = $derived(sortBy === 'name' ? sortByName(unsorted) : sortByRecentlyRunning(unsorted));
	let statsByShard = $state<Record<string, UsageStats>>({});
	let loadingStats = $state<Record<string, boolean>>({});

	// Re-fetch only when ids/states change, not whenever `data` gets a new object identity (that aborted in-flight requests).
	let statsKey = $derived(`${ownerId}|${pendingRuntime}|${unsorted.map((s) => `${s.id}:${s.runtimeState}`).sort().join(',')}`);
	let listElement = $state<HTMLDivElement>();

	$effect(() => {
		void statsKey;
		void listElement;
		return untrack(() => loadStats());
	});

	function loadStats() {
		const running = new Set(shards.filter((shard) => shard.runtimeState === 'running').map((shard) => shard.id));
		statsByShard = {};
		loadingStats = {};
		if (pendingRuntime) {
			for (const shard of shards) {
				const cached = getCachedStats(ownerId, shard.id);
				if (cached) {
					statsByShard[shard.id] = cached;
					loadingStats[shard.id] = true;
				}
			}
			return;
		}
		for (const shard of shards) {
			if (!running.has(shard.id)) clearCachedStats(ownerId, shard.id);
			else {
				loadingStats[shard.id] = true;
				const cached = getCachedStats(ownerId, shard.id);
				if (cached) statsByShard[shard.id] = cached;
			}
		}
		if (!running.size) return;
		const queue = createVisibleQueue(async (id, signal) => {
			try {
				const response = await fetch(`/shards/${encodeURIComponent(id)}/stats`, { cache: 'no-store', signal });
				const body = response.ok ? await response.json() : null;
				if (body?.stats && !signal.aborted) {
					statsByShard[id] = body.stats;
					cacheStats(ownerId, id, body.stats);
				}
			} finally {
				if (!signal.aborted) loadingStats[id] = false;
			}
		});
		const elements = listElement?.querySelectorAll<HTMLElement>('[data-stat-shard]') ?? [];
		const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
			for (const entry of entries) {
				const id = (entry.target as HTMLElement).dataset.statShard!;
				if (running.has(id)) queue.setVisible(id, entry.isIntersecting);
			}
		}, { rootMargin: '200px' });
		for (const element of elements) {
			if (observer) observer.observe(element);
			else if (running.has(element.dataset.statShard!)) queue.setVisible(element.dataset.statShard!, true);
		}
		return () => { observer?.disconnect(); queue.stop(); };
	}

	let findingCount = $derived(
		(reconcile?.shards?.orphaned?.length ?? 0) +
			(reconcile?.shards?.inconsistent?.length ?? 0) +
			(reconcile?.invalidManifests?.length ?? 0) +
			(reconcile?.abandonedTmpDirs?.length ?? 0)
	);
	let onlineCount = $derived(shards.filter((shard) => shard.runtimeState === 'running').length);
	let allocatedMemoryMb = $derived(shards.reduce((total, shard) => total + shard.memoryMb, 0));

	function formatMemory(mb: number): string {
		if (mb >= 1024) return `${(mb / 1024).toFixed(mb % 1024 === 0 ? 0 : 1)} GB`;
		return `${mb.toFixed(0)} MB`;
	}

	function formatDriver(driver: string): string {
		return driver
			.replace(/^minecraft\./, '')
			.split('.')
			.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
			.join(' ');
	}

	const pending = new FormPending();

	async function confirmSubmit(event: MouseEvent, title: string, description: string, confirmLabel: string) {
		const form = (event.currentTarget as HTMLButtonElement).form;
		if (form && (await confirmDialog({ title, description, confirmLabel, destructive: true }))) form.requestSubmit();
	}
</script>

<div class="mx-auto max-w-6xl p-4 sm:p-6" aria-busy={pendingRuntime}>
	<header class="mb-7 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
		<div>
			<h1 class="text-2xl font-semibold">Your servers</h1>
			<p class="mt-2 max-w-xl text-sm text-muted-foreground">
				See what is running, spot issues quickly, and jump straight into management.
			</p>
		</div>
		<div class="flex items-center gap-2">
			<Button href="/trash" variant="outline">Trash</Button>
			<Button href="/shards/new"><Plus data-icon="inline-start" />New server</Button>
		</div>
	</header>

	<!-- One strip instead of four single-number cards; gap-px over bg-border draws the dividers at any column count. -->
	<section aria-label="Server summary" class="mb-7 grid animate-enter grid-cols-2 gap-px overflow-hidden rounded-2xl border bg-border shadow-xs lg:grid-cols-4">
		<div class="bg-card px-4 py-3">
			<p class="flex items-center gap-1.5 text-xs text-muted-foreground"><Server class="size-3.5" aria-hidden="true" />Total servers</p>
			<p class="mt-1 flex items-baseline gap-2"><span class="text-xl font-semibold tracking-tight tabular-nums">{shards.length}</span><span class="truncate text-xs text-muted-foreground">Managed instances</span></p>
		</div>
		<div class="bg-card px-4 py-3">
			<p class="flex items-center gap-1.5 text-xs text-muted-foreground"><Activity class="size-3.5" aria-hidden="true" />Online now</p>
			{#if pendingRuntime}<Skeleton class="mt-2 h-6 w-20" />{:else}<p class="mt-1 flex items-baseline gap-2"><span class="text-xl font-semibold tracking-tight tabular-nums">{onlineCount}</span><span class="truncate text-xs text-muted-foreground">{shards.length ? `${Math.round((onlineCount / shards.length) * 100)}% of servers` : 'Nothing running'}</span></p>{/if}
		</div>
		<div class="bg-card px-4 py-3">
			<p class="flex items-center gap-1.5 text-xs text-muted-foreground"><HardDrive class="size-3.5" aria-hidden="true" />Allocated RAM</p>
			<p class="mt-1 flex items-baseline gap-2"><span class="text-xl font-semibold tracking-tight tabular-nums">{formatMemory(allocatedMemoryMb)}</span><span class="truncate text-xs text-muted-foreground">Across all servers</span></p>
		</div>
		<div class="bg-card px-4 py-3">
			<p class="flex items-center gap-1.5 text-xs text-muted-foreground"><AlertTriangle class="size-3.5" aria-hidden="true" />Needs attention</p>
			{#if pendingRuntime}<Skeleton class="mt-2 h-6 w-20" />{:else}<p class="mt-1 flex items-baseline gap-2"><span class="text-xl font-semibold tracking-tight tabular-nums">{findingCount}</span><span class="truncate text-xs text-muted-foreground">Reconciliation findings</span></p>{/if}
		</div>
	</section>

	{#if reconcile && findingCount > 0}
		<Card.Root class="mb-7 bg-warning/5 ring-warning/30 animate-enter">
			<Card.Header>
				<Card.Title class="flex items-center gap-2"><AlertTriangle class="size-4 text-warning" aria-hidden="true" />Reconciliation needed</Card.Title>
				<Card.Description>
					Docker containers and shard files disagree. Nothing changes automatically; repair each item below.
				</Card.Description>
			</Card.Header>
			<Card.Content class="grid gap-4 text-sm sm:grid-cols-2">
				{#each reconcile.shards.inconsistent as shard}
					<div>
						<p class="font-medium">Shard {shard.shardId} is inconsistent</p>
						<ul class="mt-1 list-disc pl-5 text-muted-foreground">
							{#each shard.reasons as reason}
								{#if reason.kind === 'duplicate-container'}
									<li>Container <code>{reason.containerName}</code> duplicates another container with the same shard id. Stop and remove the extra container, or delete the shard's workspace.</li>
								{:else}
									<li>Container <code>{reason.containerName}</code> has label <code>{reason.label}</code> = <code>{reason.actual}</code>, expected <code>{reason.expected}</code>. Repair the label or fix the manifest.</li>
								{/if}
							{/each}
						</ul>
					</div>
				{/each}
				{#each reconcile.shards.orphaned as orphan}
					<div>
						<p class="font-medium">Orphaned container <code>{orphan.containerName}</code></p>
						<p class="text-muted-foreground">No shard manifest matches this container{orphan.shardId ? ` (label shard id ${orphan.shardId})` : ''}.</p>
						<form method="POST" action="?/removeContainer" use:enhance={pending.enhance(`container:${orphan.containerName}`, undefined, { success: `Removed ${orphan.containerName}` })} class="mt-2">
							<input type="hidden" name="containerName" value={orphan.containerName} />
							<SubmitButton
								type="button"
								variant="destructive"
								size="sm"
								pending={pending.is(`container:${orphan.containerName}`)}
								pendingLabel="Removing…"
								onclick={(event: MouseEvent) => confirmSubmit(event, `Remove ${orphan.containerName}?`, 'The container is stopped and force-removed. Its shard files are not touched.', 'Stop and remove')}
							>Stop and remove container</SubmitButton>
						</form>
					</div>
				{/each}
				{#each reconcile.invalidManifests as invalid}
					<div>
						<p class="font-medium">Invalid manifest in <code>{invalid.shardRoot}</code></p>
						<p class="text-muted-foreground">{invalid.errors.join('; ')}</p>
					</div>
				{/each}
				{#each reconcile.abandonedTmpDirs as tmpDir}
					<div>
						<p class="font-medium">Abandoned tmp directory <code>{tmpDir}</code></p>
						<p class="text-muted-foreground">Belongs to no active operation.</p>
						<form method="POST" action="?/removeTmpDir" use:enhance={pending.enhance(`tmp:${tmpDir}`, undefined, { success: 'Temporary directory deleted' })} class="mt-2">
							<input type="hidden" name="directoryName" value={tmpDir.split('/').pop()} />
							<SubmitButton
								type="button"
								variant="destructive"
								size="sm"
								pending={pending.is(`tmp:${tmpDir}`)}
								pendingLabel="Deleting…"
								onclick={(event: MouseEvent) => confirmSubmit(event, 'Delete this temporary directory?', `${tmpDir} and everything in it is deleted permanently.`, 'Delete')}
							>Delete tmp directory</SubmitButton>
						</form>
					</div>
				{/each}
			</Card.Content>
		</Card.Root>
	{/if}

	<section aria-labelledby="servers-heading">
		<div class="mb-4 flex items-end justify-between gap-4">
			<div>
				<h2 id="servers-heading" class="text-lg font-semibold">All servers</h2>
				<p class="mt-1 text-sm text-muted-foreground">Select a server to open its console, files, settings, and backups.</p>
			</div>
			<div class="flex items-center gap-3">
				<span class="text-sm text-muted-foreground tabular-nums">{shards.length} {shards.length === 1 ? 'server' : 'servers'}</span>
				<DropdownMenu.Root>
					<DropdownMenu.Trigger class={buttonVariants({ variant: 'outline', size: 'sm' })}><ArrowUpDown data-icon="inline-start" />Sort by: {sortBy === 'name' ? 'Name' : 'Recently running'}</DropdownMenu.Trigger>
					<DropdownMenu.Content align="end" class="w-48">
						<DropdownMenu.RadioGroup bind:value={sortBy}>
							<DropdownMenu.RadioItem value="recent">Recently running</DropdownMenu.RadioItem>
							<DropdownMenu.RadioItem value="name">Name</DropdownMenu.RadioItem>
						</DropdownMenu.RadioGroup>
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			</div>
		</div>

		{#if shards.length === 0}
			<Card.Root>
				<Card.Content class="flex flex-col items-center gap-4 py-12 text-center">
					<div class="grid size-12 place-items-center rounded-2xl bg-muted text-muted-foreground"><Server class="size-5" /></div>
					<div>
						<p class="font-medium">No servers yet</p>
						<p class="mt-1 text-sm text-muted-foreground">Create your first server to get started.</p>
					</div>
					<Button href="/shards/new"><Plus data-icon="inline-start" />Create server</Button>
				</Card.Content>
			</Card.Root>
		{:else}
			<div bind:this={listElement} class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
				{#each shards as shard, index (shard.id)}
					<a data-stat-shard={shard.id} href="/shards/{shard.id}" class="group block h-full animate-enter rounded-4xl focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring" style="--i: {index}">
						<Card.Root class="h-full transition-[translate,box-shadow] duration-200 ease-out group-hover:-translate-y-0.5 group-hover:shadow-lg group-hover:ring-foreground/15">
							<Card.Header class="gap-4">
								<div class="flex items-start gap-3">
									<div class="grid size-11 shrink-0 place-items-center rounded-2xl bg-muted text-muted-foreground transition-colors duration-200 group-hover:bg-brand group-hover:text-brand-foreground">
										<Server class="size-5" />
									</div>
									<div class="min-w-0 flex-1">
										<div class="flex items-start justify-between gap-2">
											<Card.Title class="truncate text-base">{shard.displayName}</Card.Title>
											<ArrowUpRight class="size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden="true" />
										</div>
										<div class="mt-2 flex flex-wrap items-center gap-2">
											{#if pendingRuntime}<Skeleton class="h-5 w-20" />{:else}<ShardStatus state={shard.runtimeState} />{/if}
											<span class="text-xs text-muted-foreground">{formatDriver(shard.driver)}</span>
										</div>
									</div>
								</div>
								<Card.Description class="tabular-nums">Port {shard.port || '—'} · Created {new Date(shard.createdAt).toLocaleDateString()}</Card.Description>
							</Card.Header>
							<Card.Content class="mt-auto">
								{#if pendingRuntime && !statsByShard[shard.id]}<Skeleton class="h-20 w-full rounded-2xl" />{:else}
								<div class="grid grid-cols-3 gap-2 rounded-2xl border bg-muted/25 p-3">
									<div>
										<div class="flex items-center gap-1.5 text-xs text-muted-foreground"><Cpu class="size-3.5" /> CPU</div>
										<p class:animate-pulse={loadingStats[shard.id] && !!statsByShard[shard.id]} class="mt-2 text-lg font-semibold tracking-tight tabular-nums motion-reduce:animate-none">{statsByShard[shard.id]?.cpuPercent != null ? `${statsByShard[shard.id].cpuPercent!.toFixed(1)}%` : '—'}</p>
										<p class="mt-0.5 text-[11px] text-muted-foreground">{loadingStats[shard.id] ? (statsByShard[shard.id] ? 'Updating usage…' : 'Waiting for usage…') : statsByShard[shard.id]?.cpuPercent != null ? 'Last available usage' : shard.runtimeState === 'running' ? 'Unavailable' : 'Server offline'}</p>
									</div>
									<div>
										<div class="flex items-center gap-1.5 text-xs text-muted-foreground"><HardDrive class="size-3.5" /> Memory</div>
										<p class:animate-pulse={loadingStats[shard.id] && !!statsByShard[shard.id]} class="mt-2 text-lg font-semibold tracking-tight tabular-nums motion-reduce:animate-none">{statsByShard[shard.id] ? formatMemory(statsByShard[shard.id].memoryMb) : formatMemory(shard.memoryMb)}</p>
										<p class="mt-0.5 text-[11px] text-muted-foreground">{statsByShard[shard.id] ? `of ${formatMemory(shard.memoryMb)}` : 'Allocated limit'}</p>
									</div>
									<div>
										<div class="flex items-center gap-1.5 text-xs text-muted-foreground"><Users class="size-3.5" /> Players</div>
										<p class:animate-pulse={loadingStats[shard.id] && !!statsByShard[shard.id]} class="mt-2 text-lg font-semibold tracking-tight tabular-nums motion-reduce:animate-none">{statsByShard[shard.id]?.players ? statsByShard[shard.id].players!.online : '—'}</p>
										<p class="mt-0.5 text-[11px] text-muted-foreground">{statsByShard[shard.id]?.players ? `of ${statsByShard[shard.id].players!.max}` : loadingStats[shard.id] ? 'Waiting for usage…' : shard.runtimeState === 'running' ? 'Unavailable' : 'Server offline'}</p>
									</div>
								</div>
								{/if}
							</Card.Content>
							</Card.Root>
					</a>
				{/each}
			</div>
		{/if}
	</section>
</div>
