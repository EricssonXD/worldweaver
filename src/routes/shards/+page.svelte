<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import type { ShardListItem } from './+page.server';

	let { data } = $props();
	let { shards, invalidCount } = $derived(data);
</script>

<div class="p-6 max-w-5xl mx-auto">
	<div class="flex items-center justify-between mb-6">
		<h1 class="text-2xl font-bold">Shards</h1>
		<a href="/shards/new">
			<Button>Create Shard</Button>
		</a>
	</div>

	{#if invalidCount > 0}
		<Card.Root class="mb-4 border-destructive">
			<Card.Content>
				<p class="text-sm text-destructive">
					{invalidCount} shard manifest{invalidCount === 1 ? '' : 's'} with errors.
					Check the server logs for details.
				</p>
			</Card.Content>
		</Card.Root>
	{/if}

	{#if shards.length === 0}
		<Card.Root>
			<Card.Content>
				<p class="text-muted-foreground text-center py-8">
					No shards yet. Create your first one!
				</p>
			</Card.Content>
		</Card.Root>
	{:else}
		<div class="grid gap-4">
			{#each shards as shard}
				<a href="/shards/{shard.id}" class="block">
					<Card.Root class="hover:bg-accent/50 transition-colors">
						<Card.Header>
							<div class="flex items-center justify-between">
								<Card.Title>{shard.displayName}</Card.Title>
								<Badge variant="outline">{shard.driver}</Badge>
							</div>
							<Card.Description>
								Port {shard.port} &middot; Created {new Date(shard.createdAt).toLocaleDateString()}
							</Card.Description>
						</Card.Header>
					</Card.Root>
				</a>
			{/each}
		</div>
	{/if}
</div>
