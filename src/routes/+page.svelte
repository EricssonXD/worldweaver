<script lang="ts">
	import { onMount } from 'svelte';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';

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
		<Card.Root>
			<Card.Header>
				<Card.Title>Dashboard</Card.Title>
			</Card.Header>
			<Card.Content>
				{#if health}
					<Badge variant={health.status === 'ok' ? 'default' : 'destructive'}>
						{health.status}
					</Badge>
				{:else}
					<p class="text-sm text-muted-foreground">Loading…</p>
				{/if}
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header>
				<Card.Title>Shards</Card.Title>
			</Card.Header>
			<Card.Content>
				<p class="text-sm text-muted-foreground">No shards created yet.</p>
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header>
				<Card.Title>Quick Actions</Card.Title>
			</Card.Header>
			<Card.Content>
				<form action="/logout" method="post">
					<Button variant="link" type="submit" class="h-auto p-0">Sign Out</Button>
				</form>
			</Card.Content>
		</Card.Root>
	</div>
</div>
