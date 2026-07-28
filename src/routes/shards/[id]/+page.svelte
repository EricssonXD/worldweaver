<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { onMount, onDestroy } from 'svelte';

	let { data, form } = $props();

	let shard = $derived(data.shard);
	let startup = $derived(data.startup);
	let runtimeState = $derived(startup?.status === 'starting' ? 'starting' : data.runtimeState);
	let stats = $derived(data.stats);
	let logLines = $state<string[]>([]);
	let logConnected = $state(false);
	let commandInput = $state('');
	let commandOutput = $state('');
	let eventSource: EventSource | null = null;
	let refreshTimer: ReturnType<typeof setInterval> | null = null;

	function connectLogs() {
		logLines = [];
		logConnected = true;
		eventSource = new EventSource(`/shards/${shard.id}/logs`);
		eventSource.onmessage = (event) => {
			logLines = [...logLines, event.data].slice(-500);
		};
		eventSource.onerror = () => {
			// Server closed or unavailable — stop retrying after a few
		};
	}

	function disconnectLogs() {
		eventSource?.close();
		eventSource = null;
		logConnected = false;
	}

	onMount(() => {
		if (runtimeState === 'running') {
			connectLogs();
		} else if (runtimeState === 'starting') {
			refreshTimer = setInterval(() => window.location.reload(), 1000);
		}
	});

	onDestroy(() => {
		eventSource?.close();
		if (refreshTimer) clearInterval(refreshTimer);
	});
</script>

<div class="p-6 max-w-5xl mx-auto">
	<a href="/shards" class="text-sm text-muted-foreground hover:underline mb-4 inline-block">&larr; Back to Shards</a>

	{#if form?.message}
		<div class="mb-4 p-3 rounded-md {form?.success ? 'bg-green-500/10 text-green-600' : 'bg-destructive/10 text-destructive'} text-sm">
			{form.message}
		</div>
	{/if}
	{#if startup?.status === 'starting'}
		<div class="mb-4 p-3 rounded-md bg-muted text-sm" role="status">
			{startup.message}. This can take a few minutes while Docker pulls the Minecraft image.
		</div>
	{:else if startup?.status === 'failed'}
		<div class="mb-4 p-3 rounded-md bg-destructive/10 text-destructive text-sm" role="alert">
			Startup failed: {startup.message}
		</div>
	{/if}

	<Card.Root class="mb-6">
		<Card.Header>
			<div class="flex items-center justify-between">
				<div>
					<Card.Title>{shard.displayName}</Card.Title>
					<Card.Description>
						{shard.driver} &middot; Port {shard.port}
					</Card.Description>
				</div>
				<div class="flex items-center gap-2">
					<Badge variant={runtimeState === 'running' ? 'default' : 'secondary'}>
						{runtimeState}
					</Badge>
				</div>
			</div>
		</Card.Header>

		<Card.Content>
			<div class="flex gap-2 mb-4">
				{#if runtimeState === 'starting'}
					<form method="post" action="?/cancel">
						<Button type="submit" variant="destructive">Force Quit</Button>
					</form>
				{:else}
					<form method="post" action="?/start">
						<Button type="submit" variant="default" disabled={runtimeState !== 'stopped'}>Start</Button>
					</form>
					<form method="post" action="?/stop">
						<Button type="submit" variant="secondary" disabled={runtimeState !== 'running'}>Stop</Button>
					</form>
					<form method="post" action="?/restart">
						<Button type="submit" variant="outline" disabled={runtimeState !== 'running'}>Restart</Button>
					</form>
				{/if}
			</div>

			{#if stats}
				<div class="grid grid-cols-3 gap-4 mb-4 text-sm">
					<div class="p-3 rounded-md bg-muted">
						<span class="text-muted-foreground">CPU</span>
						<p class="font-mono text-lg">{stats.cpuPercent.toFixed(1)}%</p>
					</div>
					<div class="p-3 rounded-md bg-muted">
						<span class="text-muted-foreground">Memory</span>
						<p class="font-mono text-lg">{stats.memoryMb.toFixed(0)} MB</p>
					</div>
					<div class="p-3 rounded-md bg-muted">
						<span class="text-muted-foreground">Memory %</span>
						<p class="font-mono text-lg">{stats.memoryPercent.toFixed(1)}%</p>
					</div>
				</div>
			{/if}
		</Card.Content>
	</Card.Root>

	<Card.Root class="mb-6">
		<Card.Header>
			<Card.Title>Console</Card.Title>
		</Card.Header>
		<Card.Content>
			<form method="post" action="?/command" class="flex gap-2 mb-4">
				<Input
					type="text"
					name="command"
					bind:value={commandInput}
					placeholder="Type a command..."
					class="flex-1"
				/>
				<Button type="submit" variant="outline">Send</Button>
			</form>

			{#if commandOutput}
				<pre class="text-xs p-3 rounded bg-muted mb-4 overflow-x-auto">{commandOutput}</pre>
			{/if}
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<div class="flex items-center justify-between">
				<Card.Title>Live Logs</Card.Title>
				<div class="flex gap-2">
					{#if logConnected}
						<Button variant="ghost" size="sm" onclick={disconnectLogs}>Disconnect</Button>
					{:else}
						<Button variant="ghost" size="sm" onclick={connectLogs}>Connect</Button>
					{/if}
					<Button variant="ghost" size="sm" onclick={() => (logLines = [])}>Clear</Button>
				</div>
			</div>
		</Card.Header>
		<Card.Content>
			<pre class="text-xs p-3 rounded bg-black text-green-400 overflow-auto max-h-96 font-mono">
				{#if logLines.length === 0 && !logConnected}
					<span class="text-gray-500">Click "Connect" to start streaming logs.</span>
				{:else if logLines.length === 0 && logConnected}
					<span class="text-gray-500">Connected, waiting for log output…</span>
				{:else}
					{#each logLines as line}
						{line.trim()}
						<br />
					{/each}
				{/if}
			</pre>
		</Card.Content>
	</Card.Root>
</div>
