<script lang="ts">
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { enhance } from '$app/forms';
	import * as Card from '$lib/components/ui/card';
	import * as Field from '$lib/components/ui/field';
	import { Input } from '$lib/components/ui/input';

	let error = $state('');
	let success = $state(false);
	let submitting = $state(false);
</script>

<svelte:head><title>Sign in · Worldweaver</title></svelte:head>

<div class="flex min-h-[calc(100dvh-3.5rem)] items-center justify-center p-4">
	<Card.Root class="w-full max-w-sm animate-enter">
		<Card.Header>
			<Card.Title class="text-lg">Sign in</Card.Title>
			<Card.Description>Manage your game servers.</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if error}
				<p class="mb-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">{error}</p>
			{/if}

			{#if success}
				<p class="mb-4 text-sm text-success" role="status">Signed in. Redirecting…</p>
			{/if}

			<form method="post" use:enhance={({ formData, action, cancel }) => {
				error = '';
				success = false;
				submitting = true;
				return async ({ result }) => {
					if (result.type !== 'success') submitting = false;
					if (result.type === 'failure') {
						error = (result.data as Record<string, string>)?.message ?? 'Login failed';
					} else if (result.type === 'success') {
						success = true;
						window.location.href = '/';
					}
				};
			}}>
				<Field.FieldGroup class="gap-4">
					<Field.Field>
						<Field.FieldLabel for="username">Username</Field.FieldLabel>
						<Input id="username" name="username" type="text" required autocomplete="username" />
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="password">Password</Field.FieldLabel>
						<Input id="password" name="password" type="password" required autocomplete="current-password" />
					</Field.Field>
				</Field.FieldGroup>
				<SubmitButton class="mt-4 w-full" pending={submitting} pendingLabel="Signing in…">Sign in</SubmitButton>
			</form>
		</Card.Content>
	</Card.Root>
</div>
