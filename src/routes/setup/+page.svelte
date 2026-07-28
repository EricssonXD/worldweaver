<script lang="ts">
	import { enhance } from '$app/forms';

	let error = $state('');
	let success = $state(false);
</script>

<div class="flex min-h-screen items-center justify-center p-4">
	<div class="w-full max-w-md">
		<h1 class="text-2xl font-bold mb-2">Setup Worldweaver</h1>
		<p class="text-muted-foreground mb-6">
			Create the owner account to get started. The setup token was printed to container logs on first boot.
		</p>

		{#if error}
			<div class="bg-destructive/10 text-destructive p-3 rounded mb-4">{error}</div>
		{/if}

		{#if success}
			<div class="text-green-600 p-3 rounded mb-4">Owner account created! <a href="/login" class="underline">Sign in</a></div>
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
		}} class="space-y-4">
			<div>
				<label for="token" class="block text-sm font-medium mb-1">Setup Token</label>
				<input id="token" name="token" type="text" required
					class="w-full rounded border border-input bg-background px-3 py-2 text-sm" />
			</div>
			<div>
				<label for="username" class="block text-sm font-medium mb-1">Username</label>
				<input id="username" name="username" type="text" required
					class="w-full rounded border border-input bg-background px-3 py-2 text-sm" />
			</div>
			<div>
				<label for="password" class="block text-sm font-medium mb-1">Password</label>
				<input id="password" name="password" type="password" required minlength={12}
					class="w-full rounded border border-input bg-background px-3 py-2 text-sm" />
			</div>
			<div>
				<label for="confirmPassword" class="block text-sm font-medium mb-1">Confirm Password</label>
				<input id="confirmPassword" name="confirmPassword" type="password" required
					class="w-full rounded border border-input bg-background px-3 py-2 text-sm" />
			</div>
			<button type="submit"
				class="w-full rounded bg-primary text-primary-foreground px-4 py-2 text-sm font-medium hover:bg-primary/90">
				Create Owner Account
			</button>
		</form>
	</div>
</div>
