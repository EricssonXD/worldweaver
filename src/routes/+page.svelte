<script lang="ts">
	import { onMount } from 'svelte';

	let health = $state<{ status: string; setupComplete?: boolean } | null>(null);

	onMount(async () => {
		const res = await fetch('/health');
		health = await res.json();
	});
</script>

<div class="p-6 max-w-5xl mx-auto">
	<h1 class="text-3xl font-bold mb-2">Worldweaver</h1>
	<p class="text-muted-foreground mb-8">Game server management panel</p>

	<div class="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
		<div class="rounded-lg border bg-card p-6">
			<h2 class="text-lg font-semibold mb-2">Dashboard</h2>
			{#if health}
				<p class="text-sm text-muted-foreground">Status: {health.status}</p>
			{:else}
				<p class="text-sm text-muted-foreground">Loading...</p>
			{/if}
		</div>

		<div class="rounded-lg border bg-card p-6">
			<h2 class="text-lg font-semibold mb-2">Shards</h2>
			<p class="text-sm text-muted-foreground">No shards created yet.</p>
		</div>

		<div class="rounded-lg border bg-card p-6">
			<h2 class="text-lg font-semibold mb-2">Quick Actions</h2>
			<form action="/logout" method="post">
				<button type="submit" class="text-sm text-muted-foreground hover:text-foreground underline">
					Sign Out
				</button>
			</form>
		</div>
	</div>
</div>
