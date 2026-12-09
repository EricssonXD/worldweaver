<script lang="ts">
	import { Button, type ButtonProps } from '$lib/components/ui/button';
	import { LoaderCircle } from '@lucide/svelte';

	let {
		pending = false,
		pendingLabel,
		disabled,
		children,
		type = 'submit',
		...rest
	}: ButtonProps & { pending?: boolean; pendingLabel?: string } = $props();
</script>

<Button {type} disabled={disabled || pending} aria-busy={pending || undefined} {...rest}>
	{#if pending}
		<span data-icon="inline-start" class="animate-delayed-in inline-flex" aria-hidden="true"><LoaderCircle class="animate-spin" /></span>
	{/if}
	{#if pending && pendingLabel}{pendingLabel}{:else}{@render children?.()}{/if}
</Button>
