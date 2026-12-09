<script lang="ts">
	import { enhance } from '$app/forms';
	import { ArrowLeft } from '@lucide/svelte';
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { FormPending } from '$lib/client/form-pending.svelte';
	import * as Card from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';

	let { data, form } = $props();
	const pending = new FormPending();
	let { entries = [] } = $derived(data);
</script>

<svelte:head><title>Trash · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-6xl p-4 sm:p-6">
	<a href="/shards" class="mb-4 inline-flex items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground"><ArrowLeft class="size-3.5" aria-hidden="true" />All servers</a>

	<div class="flex items-center justify-between mb-6">
		<h1 class="text-2xl font-bold">Trash</h1>
		<span class="text-sm text-muted-foreground tabular-nums">{entries.length} deleted shard{entries.length === 1 ? '' : 's'}</span>
	</div>

	{#if form?.message}
		<div class="mb-4 p-3 rounded-md bg-destructive/10 text-destructive text-sm" role="alert">
			{form.message}
		</div>
	{/if}

	{#if entries.length === 0}
		<Card.Root>
			<Card.Content class="py-8 text-center">
				<p class="font-medium">Trash is empty</p>
				<p class="mt-1 text-sm text-muted-foreground">Deleted servers appear here until you purge them.</p>
			</Card.Content>
		</Card.Root>
	{:else}
		<div class="grid gap-4">
			{#each entries as entry, index (entry.name)}
				<Card.Root class="animate-enter" style="--i: {index}">
					<Card.Header>
						<Card.Title>{entry.slug ?? entry.name}</Card.Title>
						<Card.Description>
							Deleted {entry.deletedAt ? new Date(entry.deletedAt).toLocaleString() : 'at unknown time'}
							{#if entry.shardId} &middot; {entry.shardId}{/if}
						</Card.Description>
					</Card.Header>
					<Card.Content>
						<form method="post" action="?/purge" use:enhance={pending.enhance(`purge:${entry.name}`, undefined, { success: `Purged ${entry.slug ?? entry.name}`, error: false })} class="flex flex-col gap-3 sm:flex-row sm:items-end">
							<input type="hidden" name="name" value={entry.name} />
							<div class="flex-1">
								<label for="slug-{entry.name}" class="text-sm font-medium mb-1 block">
									Type <code class="text-destructive font-bold">{entry.slug ?? 'the slug'}</code> to purge permanently
								</label>
								<Input id="slug-{entry.name}" name="slug" placeholder={entry.slug ?? 'unknown slug'} required />
							</div>
							<label class="flex items-center gap-2 text-sm sm:mb-2">
								<input type="checkbox" name="confirm" value="on" required />
								I understand this is irreversible
							</label>
							<SubmitButton variant="destructive" pending={pending.is(`purge:${entry.name}`)} pendingLabel="Purging…">Purge</SubmitButton>
						</form>
					</Card.Content>
				</Card.Root>
			{/each}
		</div>
	{/if}
</div>
