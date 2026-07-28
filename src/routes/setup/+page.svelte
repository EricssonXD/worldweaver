<script lang="ts">
	let token = $state('');
	let username = $state('');
	let password = $state('');
	let confirmPassword = $state('');
	let error = $state('');
	let success = $state(false);

	async function handleSubmit(e: Event) {
		e.preventDefault();
		error = '';
		success = false;

		if (password !== confirmPassword) {
			error = 'Passwords do not match';
			return;
		}
		if (password.length < 12) {
			error = 'Password must be at least 12 characters';
			return;
		}

		const res = await fetch('/setup', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ token, username, password })
		});

		if (res.ok) {
			success = true;
			window.location.href = '/login';
		} else {
			const body = await res.json();
			error = body.message ?? 'Setup failed';
		}
	}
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

		<form onsubmit={handleSubmit} class="space-y-4">
			<div>
				<label for="token" class="block text-sm font-medium mb-1">Setup Token</label>
				<input id="token" type="text" bind:value={token} required
					class="w-full rounded border border-input bg-background px-3 py-2 text-sm" />
			</div>
			<div>
				<label for="username" class="block text-sm font-medium mb-1">Username</label>
				<input id="username" type="text" bind:value={username} required
					class="w-full rounded border border-input bg-background px-3 py-2 text-sm" />
			</div>
			<div>
				<label for="password" class="block text-sm font-medium mb-1">Password</label>
				<input id="password" type="password" bind:value={password} required minlength={12}
					class="w-full rounded border border-input bg-background px-3 py-2 text-sm" />
			</div>
			<div>
				<label for="confirm" class="block text-sm font-medium mb-1">Confirm Password</label>
				<input id="confirm" type="password" bind:value={confirmPassword} required
					class="w-full rounded border border-input bg-background px-3 py-2 text-sm" />
			</div>
			<button type="submit"
				class="w-full rounded bg-primary text-primary-foreground px-4 py-2 text-sm font-medium hover:bg-primary/90">
				Create Owner Account
			</button>
		</form>
	</div>
</div>
