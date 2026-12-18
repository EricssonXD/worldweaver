<script lang="ts">
	import { page } from '$app/state';
	import { ArrowLeft } from '@lucide/svelte';
	import { cn } from '$lib/utils';

	let shardId = $derived(page.params.id);
	let currentPath = $derived(page.url.pathname);

	const links = [
		{ label: 'Overview', suffix: '' },
		{ label: 'Files', suffix: '/files' },
		{ label: 'Backups', suffix: '/backups' },
		{ label: 'Settings', suffix: '/settings' }
	];

	function hrefFor(suffix: string): string {
		return `/shards/${shardId}${suffix}`;
	}

	function isActive(suffix: string): boolean {
		const href = hrefFor(suffix);
		return suffix === '' ? currentPath === href : currentPath === href || currentPath.startsWith(`${href}/`);
	}
</script>

<div class="mb-6 flex flex-col gap-3 border-b">
	<a href="/shards" class="inline-flex w-fit items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground">
		<ArrowLeft class="size-3.5" aria-hidden="true" />All servers
	</a>
	<nav aria-label="Shard navigation" class="-mb-px flex items-center gap-1 overflow-x-auto text-sm">
		{#each links as link (link.suffix)}
			{@const active = isActive(link.suffix)}
			<a
				href={hrefFor(link.suffix)}
				aria-current={active ? 'page' : undefined}
				class={cn(
					'shrink-0 rounded-t-md border-b-2 border-transparent px-3 py-2 text-muted-foreground transition-colors duration-150 hover:text-foreground active:bg-accent active:text-accent-foreground',
					active && 'border-primary font-medium text-foreground'
				)}
			>
				{link.label}
			</a>
		{/each}
	</nav>
</div>
