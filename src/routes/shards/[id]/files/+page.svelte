<script lang="ts">
	import { enhance } from '$app/forms';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Folder, File as FileIcon, Pencil, Search as SearchIcon } from '@lucide/svelte';

	let { data } = $props();

	let shard = $derived(data.shard);
	let listing = $derived(data.listing);
	let search = $derived(data.search);
	let preview = $state<{ name: string; content: string; truncated: boolean; binary: boolean } | null>(null);
	let previewError = $state<string | null>(null);
	let loading = $state(false);
	/** Full relative path of the row currently in rename mode ('' = none). */
	let renaming = $state('');
	let newNameValue = $state('');

	const segments = $derived(listing ? (listing.path === '' ? [] : listing.path.split('/')) : []);

	function crumbPath(index: number): string {
		return segments.slice(0, index + 1).join('/');
	}

	function dirHref(relPath: string): string {
		return `/shards/${shard.id}/files?path=${encodeURIComponent(relPath)}`;
	}

	function parentPath(relPath: string): string {
		const idx = relPath.lastIndexOf('/');
		return idx === -1 ? '' : relPath.slice(0, idx);
	}

	async function openFile(relPath: string) {
		preview = null;
		previewError = null;
		loading = true;
		try {
			const res = await fetch(`/shards/${shard.id}/files/content?path=${encodeURIComponent(relPath)}`);
			const body = await res.json();
			if (!res.ok) {
				previewError = body.message ?? 'Could not read file';
			} else {
				preview = { name: relPath.split('/').pop() ?? relPath, content: body.content, truncated: body.truncated, binary: body.binary };
			}
		} catch {
			previewError = 'Could not read file';
		} finally {
			loading = false;
		}
	}

	function startRename(relPath: string) {
		renaming = relPath;
		newNameValue = relPath.split('/').pop() ?? '';
		preview = null;
		previewError = null;
	}

	type ActionSubmit = () => (input: {
		result: { type: string; data?: unknown };
		update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void>;
	}) => Promise<void>;

	const renameEnhance: ActionSubmit = () => {
		return async ({ result, update }) => {
			if (result.type === 'failure') {
				previewError = (result.data as { message?: string })?.message ?? 'Rename failed';
				return;
			}
			preview = null;
			previewError = null;
			renaming = '';
			await update({ reset: true, invalidateAll: true });
		};
	};

	function formatBytes(bytes: number): string {
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
		return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
	}
</script>

{#snippet renameForm(relPath: string)}
	<form method="post" action="?/rename" use:enhance={renameEnhance} class="flex items-center gap-2 py-1 px-1">
		<input type="hidden" name="path" value={parentPath(relPath)} />
		<input type="hidden" name="name" value={relPath.split('/').pop()} />
		<Input
			name="newName"
			bind:value={newNameValue}
			aria-label="New name for {relPath}"
			class="max-w-xs"
			required
		/>
		<Button type="submit" variant="default" size="sm">Rename</Button>
		<button
			type="button"
			onclick={() => (renaming = '')}
			class="text-sm text-muted-foreground hover:underline"
		>Cancel</button>
	</form>
{/snippet}

<div class="p-6 max-w-5xl mx-auto">
	<a href={`/shards/${shard.id}`} class="text-sm text-muted-foreground hover:underline mb-4 inline-block">&larr; Back to {shard.displayName}</a>

	<Card.Root class="mb-6">
		<Card.Header>
			<Card.Title>Files — {shard.displayName}</Card.Title>
			<Card.Description>View and rename files in this shard's /data directory</Card.Description>
		</Card.Header>
		<Card.Content>
			<form method="get" action={`/shards/${shard.id}/files`} class="flex gap-2 mb-4">
				<Input name="q" value={search?.query ?? ''} placeholder="Search files…" aria-label="Search files" class="max-w-xs" />
				<Button type="submit" variant="outline" data-icon="inline-start"><SearchIcon size={16} />Search</Button>
			</form>

			{#if search}
				<div class="flex items-center gap-2 mb-4">
					<p class="text-sm text-muted-foreground">
						{search.results.length} result{search.results.length === 1 ? '' : 's'} for
						<span class="font-medium text-foreground">"{search.query}"</span>
					</p>
					<a href={dirHref('')} class="text-sm text-muted-foreground hover:underline">Clear search</a>
				</div>
				{#if search.results.length === 0}
					<p class="text-muted-foreground text-sm">No files match "{search.query}".</p>
				{:else}
					<ul class="divide-y divide-border">
						{#each search.results as result}
							<li>
								{#if renaming === result.path}
									{@render renameForm(result.path)}
								{:else}
									<div class="flex items-center gap-2 py-2 px-1">
										{#if result.isDirectory}
											<a href={dirHref(result.path)} class="flex items-center gap-2 flex-1 min-w-0 rounded hover:bg-muted/50">
												<Folder size={16} class="text-primary shrink-0" />
												<span class="text-sm">{result.path}/</span>
											</a>
										{:else}
											<button
												onclick={() => openFile(result.path)}
												class="flex items-center gap-2 flex-1 min-w-0 text-left rounded hover:bg-muted/50"
											>
												<FileIcon size={16} class="text-muted-foreground shrink-0" />
												<span class="text-sm truncate">{result.path}</span>
											</button>
										{/if}
										<span class="text-xs text-muted-foreground shrink-0">{formatBytes(result.size)}</span>
										<button
											type="button"
											onclick={() => startRename(result.path)}
											aria-label="Rename {result.path}"
											title="Rename"
											class="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted shrink-0"
										>
											<Pencil size={14} />
										</button>
									</div>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			{:else if listing}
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
							{@const fullPath = listing.path ? `${listing.path}/${entry.name}` : entry.name}
							<li>
								{#if renaming === fullPath}
									{@render renameForm(fullPath)}
								{:else}
									<div class="flex items-center gap-2 py-2 px-1">
										{#if entry.isDirectory}
											<a href={dirHref(fullPath)} class="flex items-center gap-2 flex-1 min-w-0 rounded hover:bg-muted/50">
												<Folder size={16} class="text-primary shrink-0" />
												<span class="text-sm">{entry.name}/</span>
											</a>
										{:else}
											<button
												onclick={() => openFile(fullPath)}
												class="flex items-center gap-2 flex-1 min-w-0 text-left rounded hover:bg-muted/50"
											>
												<FileIcon size={16} class="text-muted-foreground shrink-0" />
												<span class="text-sm truncate">{entry.name}</span>
											</button>
										{/if}
										<span class="text-xs text-muted-foreground shrink-0">
											{formatBytes(entry.size)}{entry.isDirectory ? '' : ` · ${new Date(entry.mtimeMs).toLocaleString()}`}
										</span>
										<button
											type="button"
											onclick={() => startRename(fullPath)}
											aria-label="Rename {fullPath}"
											title="Rename"
											class="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-muted shrink-0"
										>
											<Pencil size={14} />
										</button>
									</div>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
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
