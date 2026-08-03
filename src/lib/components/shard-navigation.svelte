<script lang="ts">
	import { page } from '$app/state';

	let { shardId }: { shardId: string } = $props();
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

<div class="mb-6 border-b bg-muted/20 -mx-4 px-4 sm:-mx-6 sm:px-6">
	<div class="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 py-2">
		<a href={`/shards/${shardId}`} class="text-sm font-medium">Shard</a>
		<nav aria-label="Shard navigation" class="flex flex-wrap items-center gap-1 text-sm">
			{#each links as link}
				<a
					href={hrefFor(link.suffix)}
					aria-current={isActive(link.suffix) ? 'page' : undefined}
					class="rounded-md px-3 py-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
					class:active-nav={isActive(link.suffix)}
				>
					{link.label}
				</a>
			{/each}
		</nav>
	</div>
</div>

<style>
	.active-nav {
		background: hsl(var(--background));
		color: hsl(var(--foreground));
		font-weight: 500;
	}
</style>
