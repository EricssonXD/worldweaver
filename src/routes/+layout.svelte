<script lang="ts">
	import './layout.css';
	import favicon from '$lib/assets/favicon.svg';

	let { children } = $props();
</script>

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>Worldweaver</title>
</svelte:head>

<nav class="border-b bg-background">
	<div class="max-w-5xl mx-auto px-4 h-12 flex items-center gap-6 text-sm">
		<a href="/" class="font-semibold hover:text-primary">Worldweaver</a>
		<a href="/shards" class="text-muted-foreground hover:text-foreground transition-colors">Shards</a>
	</div>
</nav>

<main>
	{@render children()}
</main>
