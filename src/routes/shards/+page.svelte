<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import type { ShardListItem } from './+page.server';

	let { data } = $props();
	let { shards = [], reconcile } = $derived(data);

	let findingCount = $derived(
		(reconcile?.shards?.orphaned?.length ?? 0) +
			(reconcile?.shards?.inconsistent?.length ?? 0) +
			(reconcile?.invalidManifests?.length ?? 0) +
			(reconcile?.abandonedTmpDirs?.length ?? 0)
	);
</script>

<div class="p-6 max-w-5xl mx-auto">
	<div class="flex items-center justify-between mb-6">
		<h1 class="text-2xl font-bold">Shards</h1>
		<div class="flex items-center gap-2">
			<a href="/trash"><Button variant="outline">Trash</Button></a>
			<a href="/shards/new">
				<Button>Create Shard</Button>
			</a>
		</div>
	</div>

	{#if findingCount > 0}
		<Card.Root class="mb-4 border-destructive">
			<Card.Header>
				<Card.Title class="text-destructive">Reconciliation needed</Card.Title>
				<Card.Description>
					Docker containers or shard files disagree with each other. Nothing is changed automatically; repair manually below.
				</Card.Description>
			</Card.Header>
			<Card.Content class="space-y-3 text-sm">
				{#each reconcile.shards.inconsistent as shard}
					<div>
						<p class="font-medium">Shard {shard.shardId} is inconsistent</p>
						<ul class="list-disc pl-5 mt-1 text-muted-foreground">
							{#each shard.reasons as reason}
								{#if reason.kind === 'duplicate-container'}
									<li>Container <code>{reason.containerName}</code> duplicates another container with the same shard id. Stop and remove the extra container, or delete the shard's workspace.</li>
								{:else}
									<li>Container <code>{reason.containerName}</code> has label <code>{reason.label}</code> = <code>{reason.actual}</code>, expected <code>{reason.expected}</code>. Repair the label (<code>docker label</code> or recreate) or fix the manifest.</li>
								{/if}
							{/each}
						</ul>
					</div>
				{/each}
				{#each reconcile.shards.orphaned as orphan}
					<div>
						<p class="font-medium">Orphaned container <code>{orphan.containerName}</code></p>
						<p class="text-muted-foreground">No shard manifest matches this container{orphan.shardId ? ` (label shard-id ${orphan.shardId})` : ''}.</p>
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
