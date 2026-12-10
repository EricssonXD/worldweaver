<script lang="ts">
	import ShardList from './ShardList.svelte';
	let { data } = $props();
</script>

<svelte:head><title>Servers · Worldweaver</title></svelte:head>

{#await data.dashboard}
	<ShardList data={{ shards: data.manifests.map((shard) => ({ ...shard, runtimeState: 'stopped', stats: null })), reconcile: null }} pendingRuntime />
{:then dashboard}
	<ShardList data={dashboard} />
{:catch}
	<p role="alert">Unable to load server status. Please refresh the page.</p>
{/await}
