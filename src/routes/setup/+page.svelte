<script lang="ts">
	import { page } from '$app/state';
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
			<Card.Title>Setup Worldweaver</Card.Title>
			<Card.Description>
				Create the owner account to get started. The setup token is printed by <code>run.sh</code> when no owner account exists.
			</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if error}
				<p class="text-destructive text-sm mb-4">{error}</p>
			{/if}

			{#if success}
				<p class="text-green-600 text-sm mb-4">
					Owner account created! <a href="/login" class="underline">Sign in</a>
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
				return async ({ result }) => {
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
						<Field.FieldLabel for="token">Setup Token</Field.FieldLabel>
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
						<Field.FieldLabel for="confirmPassword">Confirm Password</Field.FieldLabel>
						<Input id="confirmPassword" name="confirmPassword" type="password" required />
					</Field.Field>
				</Field.FieldGroup>
				<Button type="submit" class="w-full mt-4">Create Owner Account</Button>
			</form>
		</Card.Content>
	</Card.Root>
</div>
