<script lang="ts">
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { page } from '$app/state';
	import { enhance } from '$app/forms';
	import * as Card from '$lib/components/ui/card';
	import * as Field from '$lib/components/ui/field';
	import { Input } from '$lib/components/ui/input';

	let error = $state('');
	let success = $state(false);
	let submitting = $state(false);
</script>

<svelte:head><title>Set up · Worldweaver</title></svelte:head>

<div class="flex min-h-[calc(100dvh-3.5rem)] items-center justify-center p-4">
	<Card.Root class="w-full max-w-md animate-enter">
		<Card.Header>
			<Card.Title class="text-lg">Set up Worldweaver</Card.Title>
			<Card.Description>
				Create the owner account to get started. The setup token is printed by <code>run.sh</code> when no owner account exists.
			</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if error}
				<p class="mb-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">{error}</p>
			{/if}

			{#if success}
				<p class="mb-4 text-sm text-success" role="status">
					Owner account created. <a href="/login" class="underline">Sign in</a>
				</p>
			{/if}

			<form method="post" use:enhance={({ formData, action, cancel }) => {
				error = '';
				success = false;
				if ((formData.get('password') as string) !== (formData.get('confirmPassword') as string)) {
					error = 'Passwords do not match';
					cancel();
					return;
				}
				submitting = true;
				return async ({ result }) => {
					if (result.type !== 'success') submitting = false;
					if (result.type === 'failure') {
						error = (result.data as Record<string, string>)?.message ?? 'Setup failed';
					} else if (result.type === 'success') {
						success = true;
						setTimeout(() => window.location.href = '/login', 1000);
					}
				};
			}}>
				<Field.FieldGroup class="gap-4">
					<Field.Field>
						<Field.FieldLabel for="token">Setup token</Field.FieldLabel>
						<Input id="token" name="token" type="text" value={page.url.searchParams.get('token') ?? ''} required />
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="username">Username</Field.FieldLabel>
						<Input id="username" name="username" type="text" required />
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="password">Password</Field.FieldLabel>
						<Input id="password" name="password" type="password" required minlength={12} />
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="confirmPassword">Confirm password</Field.FieldLabel>
						<Input id="confirmPassword" name="confirmPassword" type="password" required />
					</Field.Field>
				</Field.FieldGroup>
				<SubmitButton class="mt-4 w-full" pending={submitting} pendingLabel="Creating account…">Create owner account</SubmitButton>
			</form>
		</Card.Content>
	</Card.Root>
</div>
