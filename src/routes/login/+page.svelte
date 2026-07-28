<script lang="ts">
	import { enhance } from '$app/forms';
	import * as Card from '$lib/components/ui/card';
	import * as Field from '$lib/components/ui/field';
	import { Input } from '$lib/components/ui/input';
	import { Button } from '$lib/components/ui/button';

	let error = $state('');
	let success = $state(false);
</script>

<div class="flex min-h-screen items-center justify-center p-4">
	<Card.Root class="w-full max-w-md">
		<Card.Header>
			<Card.Title>Sign In</Card.Title>
			<Card.Description>Sign in to your Worldweaver panel</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if error}
				<p class="text-destructive text-sm mb-4">{error}</p>
			{/if}

			{#if success}
				<p class="text-green-600 text-sm mb-4">Signed in! Redirecting…</p>
			{/if}

			<form method="post" use:enhance={({ formData, action, cancel }) => {
				error = '';
				success = false;
				return async ({ result }) => {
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
				<Button type="submit" class="w-full mt-4">Sign In</Button>
			</form>
		</Card.Content>
	</Card.Root>
</div>
