<script lang="ts">
	import './layout.css';
	import favicon from '$lib/assets/favicon.svg';
	import { ModeWatcher, mode, toggleMode } from 'mode-watcher';
	import { Moon, Sun } from '@lucide/svelte';
	import { Button } from '$lib/components/ui/button';

	let { children } = $props();
</script>

<ModeWatcher />

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>Worldweaver</title>
</svelte:head>

<nav class="border-b bg-background">
	<div class="max-w-5xl mx-auto px-4 h-12 flex items-center gap-6 text-sm">
		<a href="/" class="font-semibold hover:text-primary">Worldweaver</a>
		<a href="/shards" class="text-muted-foreground hover:text-foreground transition-colors">Shards</a>
		<a href="/imports" class="text-muted-foreground hover:text-foreground transition-colors">Import Existing Server</a>
		<a href="/settings" class="text-muted-foreground hover:text-foreground transition-colors">Settings</a>
		<Button class="ml-auto" variant="ghost" size="icon" aria-label="Toggle theme" onclick={toggleMode}>
			{#if mode.current === 'dark'}
				<Sun />
			{:else}
				<Moon />
			{/if}
		</Button>
	</div>
</nav>

<main>
	{@render children()}
</main>
