<script lang="ts">
	import { cn, type WithoutChild } from "$lib/utils.js";
	import type { HTMLAttributes } from "svelte/elements";

	let {
		class: className,
		children,
		...restProps
	}: WithoutChild<HTMLAttributes<HTMLDivElement>> = $props();
</script>

<div
	data-slot="select-empty"
	role="status"
	aria-live="polite"
	class={cn("px-2 py-1.5 text-sm text-muted-foreground", className)}
	{...restProps}
>
	{@render children?.()}
</div>
