<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Badge } from '$lib/components/ui/badge';
	import { Folder, File as FileIcon } from '@lucide/svelte';

	let { data } = $props();

	let shard = $derived(data.shard);
	let listing = $derived(data.listing);
	let preview = $state<{ name: string; content: string; truncated: boolean; binary: boolean } | null>(null);
	let previewError = $state<string | null>(null);
	let loading = $state(false);

	const segments = $derived(listing.path === '' ? [] : listing.path.split('/'));

	function crumbPath(index: number): string {
		return segments.slice(0, index + 1).join('/');
	}

	function dirHref(relPath: string): string {
		return `/shards/${shard.id}/files?path=${encodeURIComponent(relPath)}`;
	}

	async function openFile(name: string) {
		const relPath = listing.path ? `${listing.path}/${name}` : name;
		preview = null;
		previewError = null;
		loading = true;
		try {
			const res = await fetch(`/shards/${shard.id}/files/content?path=${encodeURIComponent(relPath)}`);
			const body = await res.json();
			if (!res.ok) {
				previewError = body.message ?? 'Could not read file';
			} else {
				preview = { name, content: body.content, truncated: body.truncated, binary: body.binary };
			}
		} catch {
			previewError = 'Could not read file';
		} finally {
			loading = false;
		}
	}

	function formatBytes(bytes: number): string {
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
		return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
	}
</script>

<div class="p-6 max-w-5xl mx-auto">
	<a href={`/shards/${shard.id}`} class="text-sm text-muted-foreground hover:underline mb-4 inline-block">&larr; Back to {shard.displayName}</a>

	<Card.Root class="mb-6">
		<Card.Header>
			<div class="flex items-center justify-between">
				<div>
					<Card.Title>Files — {shard.displayName}</Card.Title>
					<Card.Description>Read-only view of this shard's /data directory</Card.Description>
				</div>
				<Badge variant="secondary">read-only</Badge>
			</div>
		</Card.Header>
		<Card.Content>
			<nav aria-label="Breadcrumb" class="flex items-center gap-1 text-sm mb-4 flex-wrap">
				<a
					href={dirHref('')}
					class={listing.path === '' ? 'font-medium' : 'text-muted-foreground hover:underline'}
				>data</a>
				{#each segments as segment, i}
					<span class="text-muted-foreground">/</span>
					<a
						href={dirHref(crumbPath(i))}
						class={i === segments.length - 1 ? 'font-medium' : 'text-muted-foreground hover:underline'}
					>{segment}</a>
				{/each}
			</nav>

			{#if listing.entries.length === 0}
				<p class="text-muted-foreground text-sm">No files in this directory.</p>
			{:else}
				<ul class="divide-y divide-border">
					{#each listing.entries as entry}
						<li>
							{#if entry.isDirectory}
								<a
									href={dirHref(listing.path ? `${listing.path}/${entry.name}` : entry.name)}
									class="flex items-center gap-2 py-2 px-1 rounded hover:bg-muted/50"
								>
									<Folder size={16} class="text-primary shrink-0" />
									<span class="text-sm">{entry.name}/</span>
									<span class="ml-auto text-xs text-muted-foreground shrink-0">{formatBytes(entry.size)}</span>
								</a>
							{:else}
								<button
									onclick={() => openFile(entry.name)}
									class="flex items-center gap-2 py-2 px-1 w-full text-left rounded hover:bg-muted/50"
								>
									<FileIcon size={16} class="text-muted-foreground shrink-0" />
									<span class="text-sm truncate">{entry.name}</span>
									<span class="ml-auto text-xs text-muted-foreground shrink-0">
										{formatBytes(entry.size)} &middot; {new Date(entry.mtimeMs).toLocaleString()}
									</span>
								</button>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</Card.Content>
	</Card.Root>

	{#if preview || previewError || loading}
		<Card.Root>
			<Card.Header>
				<Card.Title class="text-sm font-medium truncate">{preview?.name ?? (previewError ? 'Error' : 'Loading…')}</Card.Title>
			</Card.Header>
			<Card.Content>
				{#if previewError}
					<p class="text-sm text-destructive" role="alert">{previewError}</p>
				{:else if preview?.binary}
					<p class="text-sm text-muted-foreground">Binary file — preview not available.</p>
				{:else if preview}
					{#if preview.truncated}
						<p class="text-xs text-muted-foreground mb-2">File truncated at 512 KiB — preview shows the beginning.</p>
					{/if}
					<pre class="text-xs bg-muted rounded-md p-3 overflow-auto max-h-96 whitespace-pre-wrap break-all">{preview.content}</pre>
				{:else}
					<p class="text-sm text-muted-foreground">Reading…</p>
				{/if}
			</Card.Content>
		</Card.Root>
	{/if}
</div>
