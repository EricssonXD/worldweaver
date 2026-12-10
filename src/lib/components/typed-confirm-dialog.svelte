<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { enhance } from '$app/forms';
	import * as AlertDialog from '$lib/components/ui/alert-dialog';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { Input } from '$lib/components/ui/input';
	import SubmitButton from '$lib/components/submit-button.svelte';

	/** Destructive form in a dialog: the user types `expected` (posted as `inputName`) and, with `acknowledge`, ticks a box posted as confirm=on. */
	let {
		open = $bindable(false),
		title,
		description,
		action,
		expected,
		inputName,
		submit,
		pending = false,
		disabled = false,
		confirmLabel,
		pendingLabel,
		acknowledge,
		strict = true,
		fields
	}: {
		open?: boolean;
		title: string;
		description: string;
		action: string;
		expected: string;
		inputName: string;
		submit: SubmitFunction;
		pending?: boolean;
		disabled?: boolean;
		confirmLabel: string;
		pendingLabel: string;
		acknowledge?: string;
		/** false when the expected text is only a hint (e.g. an unknown slug) and the server decides. */
		strict?: boolean;
		fields?: Snippet;
	} = $props();

	let typed = $state('');
	let acknowledged = $state(false);
	$effect(() => {
		if (open) { typed = ''; acknowledged = false; }
	});
</script>

<AlertDialog.Root bind:open>
	<AlertDialog.Content>
		<form method="post" {action} use:enhance={submit} class="flex flex-col gap-4">
			{@render fields?.()}
			<AlertDialog.Header>
				<AlertDialog.Title>{title}</AlertDialog.Title>
				<AlertDialog.Description>{description} Type <code class="font-semibold text-destructive">{expected}</code> to confirm.</AlertDialog.Description>
			</AlertDialog.Header>
			<Input name={inputName} bind:value={typed} placeholder={expected} aria-label={`Type ${expected} to confirm`} autocomplete="off" required />
			{#if acknowledge}
				<label class="flex items-center gap-2 text-sm">
					<Checkbox name="confirm" bind:checked={acknowledged} required />
					{acknowledge}
				</label>
			{/if}
			<AlertDialog.Footer>
				<AlertDialog.Cancel type="button" disabled={pending}>Cancel</AlertDialog.Cancel>
				<SubmitButton variant="destructive" disabled={disabled || (strict ? typed !== expected : !typed.trim()) || (!!acknowledge && !acknowledged)} {pending} {pendingLabel}>{confirmLabel}</SubmitButton>
			</AlertDialog.Footer>
		</form>
	</AlertDialog.Content>
</AlertDialog.Root>
