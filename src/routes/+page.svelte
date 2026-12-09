<script lang="ts">
	import { onMount } from 'svelte';
	import * as Card from '$lib/components/ui/card';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import { ArrowUpRight, FolderInput, Server, Settings } from '@lucide/svelte';

	let health = $state<{ status: string; setupComplete?: boolean } | null>(null);
	let healthError = $state(false);

	onMount(async () => {
		try {
			const res = await fetch('/health');
			health = await res.json();
		} catch {
			healthError = true;
		}
	});

	const destinations = [
		{ href: '/shards', title: 'Servers', description: 'Start, stop, and manage your game servers.', icon: Server },
		{ href: '/imports', title: 'Import', description: 'Bring an existing world in from an archive.', icon: FolderInput },
		{ href: '/settings', title: 'Settings', description: 'API keys, HTTPS access, and updates.', icon: Settings }
	];
</script>

<svelte:head><title>Overview · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-6xl p-4 sm:p-6">
	<header class="mb-7 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
		<div>
			<h1 class="text-3xl font-semibold">Worldweaver</h1>
			<p class="mt-2 text-sm text-muted-foreground">Game server management panel</p>
		</div>
		<div class="flex h-6 items-center gap-2 text-sm text-muted-foreground" role="status">
			{#if health}
				<span class={health.status === 'ok' ? 'size-2 rounded-full bg-success animate-status-pulse' : 'size-2 rounded-full bg-destructive'} aria-hidden="true"></span>
				{health.status === 'ok' ? 'All systems operational' : `Service status: ${health.status}`}
			{:else if healthError}
				<span class="size-2 rounded-full bg-destructive" aria-hidden="true"></span>
				Status unavailable. Reload to retry.
			{:else}
				<span class="sr-only">Checking status…</span>
				<Skeleton class="h-4 w-40" />
			{/if}
		</div>
	</header>

	<div class="grid gap-4 md:grid-cols-3">
		{#each destinations as item, index (item.href)}
			<a href={item.href} class="group block animate-enter rounded-4xl focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring" style="--i: {index}">
				<Card.Root class="h-full transition-[translate,box-shadow] duration-200 ease-out group-hover:-translate-y-0.5 group-hover:shadow-lg group-hover:ring-foreground/15">
					<Card.Header>
						<div class="mb-2 flex items-start justify-between">
							<div class="grid size-10 place-items-center rounded-2xl bg-muted text-muted-foreground transition-colors duration-200 group-hover:bg-brand group-hover:text-brand-foreground">
								<item.icon class="size-5" />
							</div>
							<ArrowUpRight class="size-4 text-muted-foreground transition-transform duration-200 ease-out group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden="true" />
						</div>
						<Card.Title>{item.title}</Card.Title>
						<Card.Description>{item.description}</Card.Description>
					</Card.Header>
				</Card.Root>
			</a>
		{/each}
	</div>
</div>
