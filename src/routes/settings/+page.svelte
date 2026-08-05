<script lang="ts">
	import { enhance } from '$app/forms';
	import * as Card from '$lib/components/ui/card';
	import * as Field from '$lib/components/ui/field';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { untrack } from 'svelte';

	let { data, form } = $props();
	let configured = $state(untrack(() => data.curseforgeApiKey.configured));
	let preview = $state(untrack(() => data.curseforgeApiKey.preview));
	let message = $state('');

	const submit = () => {
		message = '';
		return async ({ result, update }: { result: { type: string; data?: unknown }; update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void> }) => {
			if (result.type === 'failure') {
				message = (result.data as { message?: string })?.message ?? 'Could not save settings';
			} else if (result.type === 'success') {
				const saved = result.data as { configured?: boolean; preview?: string };
				configured = saved.configured === true;
				preview = saved.preview ?? '';
				message = configured ? 'CurseForge API key saved.' : 'CurseForge API key cleared.';
			}
			await update({ reset: true, invalidateAll: true });
		};
	};
</script>

<svelte:head><title>Settings · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-3xl p-6">
	<div class="mb-6">
		<p class="text-sm font-medium text-primary">Worldweaver</p>
		<h1 class="text-3xl font-bold tracking-tight">Settings</h1>
		<p class="mt-2 text-muted-foreground">Manage integrations used across your shards.</p>
	</div>

	<Card.Root>
		<Card.Header>
			<Card.Title>CurseForge</Card.Title>
			<Card.Description>The API key is stored on the server and is never sent back to the browser.</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if message}<p class="mb-4 rounded-md border bg-muted/30 p-3 text-sm" role="status">{message}</p>{/if}
			{#if form?.message}<p class="mb-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">{form.message}</p>{/if}
			<form method="post" use:enhance={submit} class="flex flex-col gap-4">
				<Field.Field>
					<Field.FieldLabel for="curseforgeApiKey">API key</Field.FieldLabel>
					<Input id="curseforgeApiKey" name="curseforgeApiKey" type="password" autocomplete="new-password" placeholder={configured ? 'Enter a new key to replace it' : 'Paste your CurseForge API key'} />
					<Field.FieldDescription>{configured ? `Configured: ${preview}. Leave blank to clear it.` : 'Required for CurseForge modpack search and installation.'}</Field.FieldDescription>
				</Field.Field>
				<Button type="submit">Save API key</Button>
			</form>
		</Card.Content>
	</Card.Root>
</div>
