<script lang="ts">
	let username = $state('');
	let password = $state('');
	let error = $state('');

	async function handleSubmit(e: Event) {
		e.preventDefault();
		error = '';

		const res = await fetch('/login', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ username, password })
		});

		if (res.ok) {
			window.location.href = '/';
		} else {
			const body = await res.json();
			error = body.message ?? 'Login failed';
		}
	}
</script>

<div class="flex min-h-screen items-center justify-center p-4">
	<div class="w-full max-w-md">
		<h1 class="text-2xl font-bold mb-2">Sign In</h1>
		<p class="text-muted-foreground mb-6">Sign in to your Worldweaver panel</p>

		{#if error}
			<div class="bg-destructive/10 text-destructive p-3 rounded mb-4">{error}</div>
		{/if}

		<form onsubmit={handleSubmit} class="space-y-4">
			<div>
				<label for="username" class="block text-sm font-medium mb-1">Username</label>
				<input id="username" type="text" bind:value={username} required autocomplete="username"
					class="w-full rounded border border-input bg-background px-3 py-2 text-sm" />
			</div>
			<div>
				<label for="password" class="block text-sm font-medium mb-1">Password</label>
				<input id="password" type="password" bind:value={password} required autocomplete="current-password"
					class="w-full rounded border border-input bg-background px-3 py-2 text-sm" />
			</div>
			<button type="submit"
				class="w-full rounded bg-primary text-primary-foreground px-4 py-2 text-sm font-medium hover:bg-primary/90">
				Sign In
			</button>
		</form>
	</div>
</div>
