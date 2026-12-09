<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Activity, AlertTriangle, ArrowUpRight, Cpu, HardDrive, Plus, Server } from '@lucide/svelte';
	import type { ShardListItem } from './+page.server';

	let { data } = $props();
	let { shards = [], reconcile } = $derived(data);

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

	function statusMeta(state: ShardListItem['runtimeState']) {
		if (state === 'running') {
			return {
				label: 'Online',
				className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
			};
		}
		if (state === 'inconsistent') {
			return {
				label: 'Needs attention',
				className: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
			};
		}
		return {
			label: 'Offline',
			className: 'border-border bg-muted text-muted-foreground'
		};
	}
</script>

<div class="mx-auto max-w-6xl p-4 sm:p-6">
	<header class="mb-7 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
		<div>
			<p class="mb-2 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">Control center</p>
			<h1 class="text-3xl font-semibold tracking-tight">Your servers</h1>
			<p class="mt-2 max-w-xl text-sm text-muted-foreground">
				See what is running, spot issues quickly, and jump straight into management.
			</p>
		</div>
		<div class="flex items-center gap-2">
			<a href="/trash"><Button variant="outline">Trash</Button></a>
			<a href="/shards/new">
				<Button><Plus data-icon="inline-start" />New server</Button>
			</a>
		</div>
	</header>

	<section aria-label="Server summary" class="mb-7 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
		<div class="rounded-2xl border bg-card p-4 shadow-sm">
			<div class="flex items-center justify-between text-muted-foreground">
				<span class="text-sm">Total servers</span>
				<Server size={17} />
			</div>
			<p class="mt-3 text-2xl font-semibold tracking-tight">{shards.length}</p>
			<p class="mt-1 text-xs text-muted-foreground">Managed instances</p>
		</div>
		<div class="rounded-2xl border bg-card p-4 shadow-sm">
			<div class="flex items-center justify-between text-muted-foreground">
				<span class="text-sm">Online now</span>
				<Activity size={17} />
			</div>
			<p class="mt-3 text-2xl font-semibold tracking-tight">{onlineCount}</p>
			<p class="mt-1 text-xs text-muted-foreground">{shards.length ? `${Math.round((onlineCount / shards.length) * 100)}% of servers` : 'Nothing running'}</p>
		</div>
		<div class="rounded-2xl border bg-card p-4 shadow-sm">
			<div class="flex items-center justify-between text-muted-foreground">
				<span class="text-sm">Allocated RAM</span>
				<HardDrive size={17} />
			</div>
			<p class="mt-3 text-2xl font-semibold tracking-tight">{formatMemory(allocatedMemoryMb)}</p>
			<p class="mt-1 text-xs text-muted-foreground">Across all servers</p>
		</div>
		<div class="rounded-2xl border bg-card p-4 shadow-sm">
			<div class="flex items-center justify-between text-muted-foreground">
				<span class="text-sm">Needs attention</span>
				<AlertTriangle size={17} />
			</div>
			<p class="mt-3 text-2xl font-semibold tracking-tight">{findingCount}</p>
			<p class="mt-1 text-xs text-muted-foreground">Reconciliation findings</p>
		</div>
	</section>

	{#if findingCount > 0}
		<Card.Root class="mb-7 border-amber-500/30 bg-amber-500/5">
			<Card.Header>
				<Card.Title class="text-amber-700 dark:text-amber-300">Reconciliation needed</Card.Title>
				<Card.Description>
					Docker containers or shard files disagree with each other. Nothing is changed automatically; repair manually below.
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
						<form method="POST" action="?/removeContainer" onsubmit={(event) => { if (!confirm(`Force-remove ${orphan.containerName}?`)) event.preventDefault(); }} class="mt-2">
							<input type="hidden" name="containerName" value={orphan.containerName} />
							<Button type="submit" variant="destructive" size="sm">Stop and remove container</Button>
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
						<form method="POST" action="?/removeTmpDir" onsubmit={(event) => { if (!confirm(`Delete ${tmpDir}?`)) event.preventDefault(); }} class="mt-2">
							<input type="hidden" name="directoryName" value={tmpDir.split('/').pop()} />
							<Button type="submit" variant="destructive" size="sm">Delete tmp directory</Button>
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
			<span class="text-sm text-muted-foreground">{shards.length} {shards.length === 1 ? 'server' : 'servers'}</span>
		</div>

		{#if shards.length === 0}
			<Card.Root>
				<Card.Content class="flex flex-col items-center gap-4 py-12 text-center">
					<div class="grid size-12 place-items-center rounded-2xl bg-muted text-muted-foreground"><Server size={22} /></div>
					<div>
						<p class="font-medium">No servers yet</p>
						<p class="mt-1 text-sm text-muted-foreground">Create your first server to get started.</p>
					</div>
					<a href="/shards/new"><Button><Plus data-icon="inline-start" />Create server</Button></a>
				</Card.Content>
			</Card.Root>
		{:else}
			<div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
				{#each shards as shard}
					{@const state = statusMeta(shard.runtimeState)}
					<a href="/shards/{shard.id}" class="group block h-full rounded-4xl focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40">
						<Card.Root class="h-full border-border/70 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:border-foreground/20 group-hover:shadow-lg">
							<Card.Header class="gap-4">
								<div class="flex items-start gap-3">
									<div class="grid size-11 shrink-0 place-items-center rounded-2xl bg-muted text-muted-foreground transition-colors group-hover:bg-primary group-hover:text-primary-foreground">
										<Server size={20} />
									</div>
									<div class="min-w-0 flex-1">
										<div class="flex items-start justify-between gap-2">
											<Card.Title class="truncate text-base">{shard.displayName}</Card.Title>
											<ArrowUpRight size={17} class="shrink-0 text-muted-foreground transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
										</div>
										<div class="mt-2 flex flex-wrap items-center gap-2">
											<Badge variant="outline" class={state.className}>
												<span class="size-1.5 rounded-full bg-current" aria-hidden="true"></span>
												{state.label}
											</Badge>
											<span class="text-xs text-muted-foreground">{formatDriver(shard.driver)}</span>
										</div>
									</div>
								</div>
								<Card.Description>Port {shard.port || '—'} · Created {new Date(shard.createdAt).toLocaleDateString()}</Card.Description>
							</Card.Header>
							<Card.Content class="mt-auto">
								<div class="grid grid-cols-2 gap-2 rounded-2xl border bg-muted/25 p-3">
									<div>
										<div class="flex items-center gap-1.5 text-xs text-muted-foreground"><Cpu size={14} /> CPU</div>
										<p class="mt-2 text-lg font-semibold tracking-tight">{shard.stats?.cpuPercent != null ? `${shard.stats.cpuPercent.toFixed(1)}%` : '—'}</p>
										<p class="mt-0.5 text-[11px] text-muted-foreground">{shard.stats?.cpuPercent != null ? 'Current usage' : shard.runtimeState === 'running' ? 'Unavailable' : 'Server offline'}</p>
									</div>
									<div>
										<div class="flex items-center gap-1.5 text-xs text-muted-foreground"><HardDrive size={14} /> Memory</div>
										<p class="mt-2 text-lg font-semibold tracking-tight">{shard.stats ? formatMemory(shard.stats.memoryMb) : formatMemory(shard.memoryMb)}</p>
										<p class="mt-0.5 text-[11px] text-muted-foreground">{shard.stats ? `of ${formatMemory(shard.memoryMb)}` : 'Allocated limit'}</p>
									</div>
								</div>
							</Card.Content>
							<Card.Footer class="mt-4 justify-between border-t pt-4 text-sm">
								<span class="text-muted-foreground">Open management</span>
								<span class="font-medium text-foreground">Manage server</span>
							</Card.Footer>
						</Card.Root>
					</a>
				{/each}
			</div>
		{/if}
	</section>
</div>
