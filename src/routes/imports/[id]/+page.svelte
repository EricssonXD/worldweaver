<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';

	let { data } = $props();
	let sessionOverride = $state<typeof data.session | null>(null);
	let session = $derived(sessionOverride ?? data.session);
	let errorMessage = $state<string | null>(null);
	let busy = $state(false);
	let reviewed = $state(false);
	let confirmInclude = $state(false);
	let startChoice = $state<'start' | 'stopped'>('stopped');
	let target = $state<Record<string, unknown>>({});
	let initialized = false;
	type ImportInventory = { entriesScanned?: number; totalBytes?: number; worldRoots?: string[]; optionalPaths?: string[]; warnings?: string[]; suggestions?: Record<string, { value?: unknown }> };
	function inventory(): ImportInventory { return (session.detectedInventory ?? {}) as ImportInventory; }
	function suggestion(key: string): unknown { return inventory().suggestions?.[key]?.value; }
	function slugify(value: unknown): string {
		return String(value ?? 'imported-world').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'imported-world';
	}
	$effect(() => {
		if (initialized) return;
		target = {
			displayName: suggestion('displayName') ?? 'Imported Fabric world',
			slug: slugify(suggestion('displayName')),
			driver: 'minecraft.modrinth',
			minecraftVersion: suggestion('minecraftVersion') ?? '',
			modpackProjectId: suggestion('modpackProjectId') ?? '',
			modpackVersionId: suggestion('modpackVersionId') ?? '',
			javaVersion: suggestion('javaVersion') ?? 'auto',
			memoryMb: suggestion('memoryMb') ?? 4096,
			cpuLimit: suggestion('cpuLimit') ?? 2
		};
		initialized = true;
	});

	onMount(() => {
		const timer = setInterval(async () => {
			if (['succeeded', 'applied_unverified', 'failed', 'cancelled', 'manual_recovery_required'].includes(session.state)) return;
			try {
				const response = await fetch(`/imports/${encodeURIComponent(session.id)}`);
				if (response.ok) sessionOverride = (await response.json() as { session: typeof data.session }).session;
			} catch { /* keep the current state during a transient refresh failure */ }
		}, 1500);
		return () => clearInterval(timer);
	});

	function includePaths(): string[] {
		return [...new Set([...(inventory().worldRoots ?? []), ...(inventory().optionalPaths ?? []).map((path) => path.replace(/^data\//, ''))])].sort();
	}
	async function post(body: Record<string, unknown>): Promise<void> {
		busy = true; errorMessage = null;
		try {
			const response = await fetch(`/imports/${encodeURIComponent(session.id)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
			const result = await response.json() as { session?: typeof session; message?: string };
			if (!response.ok || !result.session) throw new Error(result.message ?? 'Import action failed');
			sessionOverride = result.session;
		} catch (error) { errorMessage = error instanceof Error ? error.message : 'Import action failed'; }
		finally { busy = false; }
	}
	async function review(): Promise<void> {
		await post({ action: 'review', reviewedTarget: target });
		if (!errorMessage) reviewed = true;
	}
	async function attach(): Promise<void> {
		await post({ action: 'attach', confirm: true, sourceStopped: true, includeConfirmed: confirmInclude, includePaths: includePaths(), startChoice });
		if (!errorMessage) reviewed = true;
	}
	async function cancel(): Promise<void> {
		await post({ action: 'cancel' });
		if (!errorMessage) await goto('/imports');
	}
</script>

<svelte:head><title>Import review · Worldweaver</title></svelte:head>

<main class="mx-auto max-w-4xl p-6">
	<header class="mb-6 flex items-start justify-between gap-4">
		<div><p class="text-sm font-medium text-muted-foreground">Worldweaver / import review</p><h1 class="mt-2 text-3xl font-bold tracking-tight">Review before creating</h1><p class="mt-2 text-muted-foreground">Detected values are suggestions only. Nothing is created until the final confirmation.</p></div>
		<Button variant="outline" onclick={cancel} disabled={busy || ['applying', 'succeeded', 'applied_unverified'].includes(session.state)}>Cancel</Button>
	</header>

	<p class="mb-4 rounded-md border bg-muted/30 p-3 text-sm" role="status" aria-live="polite"><strong>{session.state.replaceAll('_', ' ')}</strong>{session.receivedOffset && session.expectedSize ? ` · ${session.receivedOffset} / ${session.expectedSize} bytes` : ''}</p>
	{#if errorMessage}<p class="mb-4 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{errorMessage}</p>{/if}

	{#if session.detectedInventory}
		<section class="grid gap-4 lg:grid-cols-[1fr_1.2fr]" aria-label="Import details">
			<Card.Root>
				<Card.Header><Card.Title>Source inventory</Card.Title><Card.Description>Every detected value remains unverified until you review it.</Card.Description></Card.Header>
				<Card.Content class="grid gap-3 text-sm">
					<p><span class="font-medium">Entries:</span> {inventory().entriesScanned ?? '—'}</p>
					<p><span class="font-medium">Archive bytes:</span> {inventory().totalBytes ?? '—'}</p>
					<p><span class="font-medium">World roots:</span> {(inventory().worldRoots ?? []).join(', ') || 'none detected'}</p>
					<p><span class="font-medium">Include set:</span> {includePaths().join(', ') || 'none'}</p>
					{#if inventory().warnings?.length}<ul class="list-disc pl-5 text-amber-700">{#each inventory().warnings ?? [] as warning}<li>{warning}</li>{/each}</ul>{/if}
				</Card.Content>
			</Card.Root>

			<Card.Root>
				<Card.Header><Card.Title>Target shard</Card.Title><Card.Description>Choose an exact compatible Modrinth Fabric runtime. Direct Fabric runtime synthesis is not supported.</Card.Description></Card.Header>
				<Card.Content class="grid gap-4">
					<div class="grid gap-4 sm:grid-cols-2">
						<label class="grid gap-1 text-sm font-medium" for="displayName">Display name<input id="displayName" bind:value={target.displayName} class="h-10 rounded-md border bg-background px-3" /></label>
						<label class="grid gap-1 text-sm font-medium" for="slug">Slug<input id="slug" bind:value={target.slug} class="h-10 rounded-md border bg-background px-3" /></label>
						<label class="grid gap-1 text-sm font-medium" for="minecraftVersion">Minecraft version<input id="minecraftVersion" bind:value={target.minecraftVersion} class="h-10 rounded-md border bg-background px-3" /></label>
						<label class="grid gap-1 text-sm font-medium" for="modpackProjectId">Modrinth project ID<input id="modpackProjectId" bind:value={target.modpackProjectId} class="h-10 rounded-md border bg-background px-3" /></label>
						<label class="grid gap-1 text-sm font-medium" for="modpackVersionId">Modrinth version ID<input id="modpackVersionId" bind:value={target.modpackVersionId} class="h-10 rounded-md border bg-background px-3" /></label>
						<label class="grid gap-1 text-sm font-medium" for="javaVersion">Java<input id="javaVersion" bind:value={target.javaVersion} class="h-10 rounded-md border bg-background px-3" /></label>
					</div>
					{#if session.state === 'ready_to_create'}<Button onclick={review} disabled={busy}>Review these values</Button>{/if}
				</Card.Content>
			</Card.Root>
		</section>

		{#if session.state === 'creating_target' || reviewed}
			<Card.Root class="mt-4">
				<Card.Header><Card.Title>Final confirmation</Card.Title><Card.Description>This creates a new shard and applies only the exact include set above.</Card.Description></Card.Header>
				<Card.Content class="grid gap-4">
					<label class="flex items-start gap-2 text-sm" for="include-confirm"><input id="include-confirm" type="checkbox" bind:checked={confirmInclude} /><span>I reviewed the include list and understand the source must remain stopped.</span></label>
					<label class="grid gap-1 text-sm font-medium" for="start-choice">After applying<select id="start-choice" bind:value={startChoice} class="h-10 rounded-md border bg-background px-3"><option value="stopped">Leave stopped</option><option value="start">Start and check readiness</option></select></label>
					<Button onclick={attach} disabled={busy || !confirmInclude}>Create shard and import</Button>
				</Card.Content>
			</Card.Root>
		{/if}
	{:else}
		<Card.Root><Card.Content class="py-10 text-center"><p class="text-muted-foreground">Waiting for archive verification…</p></Card.Content></Card.Root>
	{/if}
</main>
