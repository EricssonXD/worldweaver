<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';

	let { data, form } = $props();
	let { entries = [] } = $derived(data);
</script>

<div class="p-6 max-w-5xl mx-auto">
	<a href="/shards" class="text-sm text-muted-foreground hover:underline mb-4 inline-block">&larr; Back to Shards</a>

	<div class="flex items-center justify-between mb-6">
		<h1 class="text-2xl font-bold">Trash</h1>
		<span class="text-sm text-muted-foreground">{entries.length} deleted shard{entries.length === 1 ? '' : 's'}</span>
	</div>

	{#if form?.message}
		<div class="mb-4 p-3 rounded-md bg-destructive/10 text-destructive text-sm" role="alert">
			{form.message}
		</div>
	{/if}

	{#if entries.length === 0}
		<Card.Root>
			<Card.Content>
				<p class="text-muted-foreground text-center py-8">Trash is empty.</p>
			</Card.Content>
		</Card.Root>
	{:else}
		<div class="grid gap-4">
			{#each entries as entry}
				<Card.Root>
					<Card.Header>
						<Card.Title>{entry.slug ?? entry.name}</Card.Title>
						<Card.Description>
							Deleted {entry.deletedAt ? new Date(entry.deletedAt).toLocaleString() : 'at unknown time'}
							{#if entry.shardId} &middot; {entry.shardId}{/if}
						</Card.Description>
					</Card.Header>
					<Card.Content>
						<form method="post" action="?/purge" class="flex items-end gap-3">
							<input type="hidden" name="name" value={entry.name} />
							<div class="flex-1">
								<label for="slug-{entry.name}" class="text-sm font-medium mb-1 block">
									Type <code class="text-destructive font-bold">{entry.slug ?? 'the slug'}</code> to purge permanently
								</label>
								<Input id="slug-{entry.name}" name="slug" placeholder={entry.slug ?? 'unknown slug'} required />
							</div>
							<label class="flex items-center gap-2 text-sm mb-2">
								<input type="checkbox" name="confirm" value="on" required />
								I understand this is irreversible
							</label>
							<Button type="submit" variant="destructive">Purge</Button>
						</form>
					</Card.Content>
				</Card.Root>
			{/each}
		</div>
	{/if}
</div>
