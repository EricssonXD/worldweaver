<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '$lib/utils';

	/** One settings line: label + short description on the left, control on the right (stacks on mobile). Put rows inside a `divide-y` container. */
	let { label, description, for: htmlFor, class: className, children }: { label: string; description?: string; for?: string; class?: string; children: Snippet } = $props();
</script>

<div class={cn('flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6', className)}>
	<div class="min-w-0 sm:max-w-md">
		{#if htmlFor}<label for={htmlFor} class="text-sm font-medium">{label}</label>{:else}<p class="text-sm font-medium">{label}</p>{/if}
		{#if description}<p class="text-sm text-muted-foreground">{description}</p>{/if}
	</div>
	<div class="flex shrink-0 flex-wrap items-center gap-2">{@render children()}</div>
</div>
