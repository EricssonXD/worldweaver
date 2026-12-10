<script lang="ts">
	import { enhance } from '$app/forms';
	import { ArrowLeft } from '@lucide/svelte';
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { FormPending } from '$lib/client/form-pending.svelte';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import TypedConfirmDialog from '$lib/components/typed-confirm-dialog.svelte';

	let { data, form } = $props();
	const pending = new FormPending();
	let { entries = [] } = $derived(data);
	let purgeOpen = $state(false);
	let target = $state<(typeof entries)[number] | null>(null);
	// Close on success; a failure keeps the dialog open and toasts (form.message sits behind the modal).
	const purgeAction = () => async ({ result, update }: { result: { type: string }; update: (options: { reset: boolean }) => Promise<void> }) => {
		if (result.type === 'success') purgeOpen = false;
		await update({ reset: false });
	};
</script>

<svelte:head><title>Trash · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-6xl p-4 sm:p-6">
	<a href="/shards" class="mb-4 inline-flex items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground"><ArrowLeft class="size-3.5" aria-hidden="true" />All servers</a>

	<div class="mb-6 flex items-center justify-between">
		<h1 class="text-2xl font-semibold">Trash</h1>
		<span class="text-sm text-muted-foreground tabular-nums">{entries.length} deleted shard{entries.length === 1 ? '' : 's'}</span>
	</div>

	{#if form?.message}
		<div class="mb-4 p-3 rounded-md bg-destructive/10 text-destructive text-sm" role="alert">
			{form.message}
		</div>
	{/if}

	<Card.Root class="py-1">
		<Card.Content>
			{#if entries.length === 0}
				<div class="py-8 text-center">
					<p class="font-medium">Trash is empty</p>
					<p class="mt-1 text-sm text-muted-foreground">Deleted servers appear here until you purge them.</p>
				</div>
			{:else}
				<ul class="divide-y">
					{#each entries as entry, index (entry.name)}
						<li class="flex animate-enter items-center justify-between gap-4 py-3" style="--i: {index}">
							<div class="min-w-0">
								<p class="truncate text-sm font-medium">{entry.slug ?? entry.name}</p>
								<p class="truncate text-sm text-muted-foreground">
									Deleted {entry.deletedAt ? new Date(entry.deletedAt).toLocaleString() : 'at unknown time'}{#if entry.shardId} · {entry.shardId}{/if}
								</p>
							</div>
							<Button variant="destructive" size="sm" onclick={() => { target = entry; purgeOpen = true; }}>Purge…</Button>
						</li>
					{/each}
				</ul>
			{/if}
		</Card.Content>
	</Card.Root>
</div>

{#if target}
	<TypedConfirmDialog
		bind:open={purgeOpen}
		title={`Purge ${target.slug ?? target.name}?`}
		description="Permanently deletes the server files and container. This cannot be undone."
		action="?/purge"
		expected={target.slug ?? 'the shard slug'}
		strict={!!target.slug}
		inputName="slug"
		acknowledge="I understand this is irreversible"
		submit={pending.enhance(`purge:${target.name}`, purgeAction, { success: `Purged ${target.slug ?? target.name}` })}
		pending={pending.is(`purge:${target.name}`)}
		confirmLabel="Purge"
		pendingLabel="Purging…"
	>
		{#snippet fields()}<input type="hidden" name="name" value={target?.name} />{/snippet}
	</TypedConfirmDialog>
{/if}
