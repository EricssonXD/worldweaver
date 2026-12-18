<script lang="ts">
	import { enhance } from '$app/forms';
	import { SvelteSet } from 'svelte/reactivity';
	import { Search } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Switch } from '$lib/components/ui/switch';
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { FormPending } from '$lib/client/form-pending.svelte';
	import { splitModFilename } from '$lib/client/mod-list';
	import { cn } from '$lib/utils';

	type Mod = { filename: string; disabled: boolean };
	let { shardId, mods, onError, onRefresh }: { shardId: string; mods: Mod[]; onError: (message: string | null) => void; onRefresh: () => Promise<void> } = $props();

	const pending = new FormPending();
	// Filenames whose switch differs from the saved state; Apply flips all of them in one request.
	const staged = new SvelteSet<string>();
	let query = $state('');
	const FILTERS = [['all', 'All'], ['enabled', 'Enabled'], ['disabled', 'Disabled']] as const;
	let filter = $state<(typeof FILTERS)[number][0]>('all');

	const rows = $derived(mods.map((mod) => ({ ...mod, ...splitModFilename(mod.filename) })));
	const isEnabled = (mod: Mod) => mod.disabled === staged.has(mod.filename);
	const enabledCount = $derived(rows.filter(isEnabled).length);
	const counts = $derived({ all: rows.length, enabled: enabledCount, disabled: rows.length - enabledCount });
	const visible = $derived.by(() => {
		const needle = query.trim().toLowerCase();
		return rows.filter((row) =>
			(filter === 'all' || isEnabled(row) === (filter === 'enabled')) &&
			(!needle || row.filename.toLowerCase().includes(needle) || row.name.toLowerCase().includes(needle)));
	});

	function setEnabled(filename: string, savedDisabled: boolean, enabled: boolean): void {
		// Staged means "differs from saved": enabled-and-saved-disabled, or the reverse.
		if (enabled === savedDisabled) staged.add(filename);
		else staged.delete(filename);
	}

	const apply = () => async ({ result, update }: { result: { type: string; data?: unknown }; update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void> }) => {
		onError(result.type === 'failure' ? ((result.data as { message?: string })?.message ?? 'Could not change mods') : null);
		// A partial failure still moved some mods; reload and drop staging either way so the list shows the disk state.
		if (result.type === 'success' || result.type === 'failure') staged.clear();
		await update({ reset: false, invalidateAll: false });
		await onRefresh();
	};
	const toast = { success: (data?: Record<string, unknown>) => `${data?.changed === 1 ? 'Mod' : `${data?.changed ?? ''} mods`} changed${data?.restarted ? ' and server restarted' : ''}`, error: false as const };
</script>

<div class="flex flex-col gap-3">
	<div class="flex flex-wrap items-center gap-2">
		<div class="relative min-w-48 flex-1">
			<Search class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
			<Input type="search" bind:value={query} placeholder="Search mods…" aria-label="Search pack mods" class="pl-9" />
		</div>
		<div class="flex rounded-4xl bg-muted p-0.5" role="group" aria-label="Filter mods">
			{#each FILTERS as [value, label] (value)}
				<Button size="sm" variant={filter === value ? 'outline' : 'ghost'} class={cn('h-7', filter !== value && 'border-transparent')} aria-pressed={filter === value} onclick={() => (filter = value)}>
					{label} <span class="text-muted-foreground tabular-nums">{counts[value]}</span>
				</Button>
			{/each}
		</div>
	</div>

	<div class="max-h-[28rem] overflow-y-auto rounded-2xl border">
		<div class="sticky top-0 z-10 grid grid-cols-[1fr_auto] items-center gap-3 border-b bg-card px-3 py-2 text-xs font-medium text-muted-foreground">
			<span>Mod</span>
			<div class="flex items-center gap-1">
				<span class="sr-only">Bulk actions for shown mods:</span>
				<Button variant="ghost" size="xs" disabled={!visible.length || pending.current !== null} onclick={() => visible.forEach((row) => setEnabled(row.filename, row.disabled, true))}>Enable shown</Button>
				<Button variant="ghost" size="xs" disabled={!visible.length || pending.current !== null} onclick={() => visible.forEach((row) => setEnabled(row.filename, row.disabled, false))}>Disable shown</Button>
			</div>
		</div>
		{#if visible.length === 0}
			<p class="px-3 py-8 text-center text-sm">
				<strong class="block">{query.trim() ? `No mods match “${query.trim()}”.` : `No ${filter} mods.`}</strong>
				<span class="text-muted-foreground">Try another search or change the filter.</span>
			</p>
		{:else}
			<ul class="divide-y divide-border">
				{#each visible as row (row.filename)}
					{@const enabled = isEnabled(row)}
					{@const id = `mod-${row.filename}`}
					<li class={cn('flex items-center justify-between gap-3 px-3 py-1.5 transition-colors duration-150', staged.has(row.filename) && 'bg-muted/60')}>
						<label for={id} class="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2" title={row.filename}>
							<span class={cn('truncate text-sm font-medium', !enabled && 'text-muted-foreground line-through decoration-muted-foreground/50')}>{row.name}</span>
							<span class="truncate font-mono text-xs text-muted-foreground">{row.version || row.filename}</span>
						</label>
						{#if staged.has(row.filename)}<span class="text-xs text-muted-foreground">{enabled ? 'Will enable' : 'Will disable'}</span>{/if}
						<Switch {id} size="sm" checked={enabled} disabled={pending.current !== null} onCheckedChange={(checked) => setEnabled(row.filename, row.disabled, checked)} />
					</li>
				{/each}
			</ul>
		{/if}
	</div>

	<form method="post" action={`/shards/${shardId}?/toggleMod`} use:enhance={pending.enhance('apply', apply, toast)} class="flex flex-wrap items-center justify-between gap-2">
		<p class="text-sm text-muted-foreground tabular-nums" aria-live="polite">
			{#if staged.size}{staged.size} unsaved change{staged.size === 1 ? '' : 's'} · applying restarts a running shard
			{:else}{counts.enabled} of {counts.all} enabled{visible.length !== counts.all ? ` · ${visible.length} shown` : ''}{/if}
		</p>
		{#each [...staged] as filename (filename)}<input type="hidden" name="filename" value={filename} />{/each}
		{#if staged.size}
			<div class="flex gap-2">
				<Button variant="ghost" size="sm" disabled={pending.current !== null} onclick={() => staged.clear()}>Discard</Button>
				<SubmitButton size="sm" pending={pending.is('apply')} pendingLabel="Applying…">Apply {staged.size} change{staged.size === 1 ? '' : 's'}</SubmitButton>
			</div>
		{/if}
	</form>
</div>
