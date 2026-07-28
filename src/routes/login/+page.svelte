<script lang="ts">
	import { enhance } from '$app/forms';

	let error = $state('');
	let success = $state(false);
</script>

<div class="flex min-h-screen items-center justify-center p-4">
	<div class="w-full max-w-md">
		<h1 class="text-2xl font-bold mb-2">Sign In</h1>
		<p class="text-muted-foreground mb-6">Sign in to your Worldweaver panel</p>

		{#if error}
			<div class="bg-destructive/10 text-destructive p-3 rounded mb-4">{error}</div>
		{/if}

		{#if success}
			<div class="text-green-600 p-3 rounded mb-4">Signed in! Redirecting...</div>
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
		}} class="space-y-4">
			<div>
				<label for="username" class="block text-sm font-medium mb-1">Username</label>
				<input id="username" name="username" type="text" required autocomplete="username"
					class="w-full rounded border border-input bg-background px-3 py-2 text-sm" />
			</div>
			<div>
				<label for="password" class="block text-sm font-medium mb-1">Password</label>
				<input id="password" name="password" type="password" required autocomplete="current-password"
					class="w-full rounded border border-input bg-background px-3 py-2 text-sm" />
			</div>
			<button type="submit"
				class="w-full rounded bg-primary text-primary-foreground px-4 py-2 text-sm font-medium hover:bg-primary/90">
				Sign In
			</button>
		</form>
	</div>
</div>
