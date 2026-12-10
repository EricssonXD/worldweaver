<script lang="ts">
	import ShardDetail from './ShardDetail.svelte';
	let { data } = $props();
</script>

<svelte:head><title>{data.shard.displayName} · Worldweaver</title></svelte:head>

{#await data.runtimeData}
	<div class="mx-auto max-w-6xl p-4 sm:p-6" aria-busy="true">
		<h1>{data.shard.displayName}</h1>
		<p>Loading server status…</p>
	</div>
{:then runtimeData}
	{#key data.shard.id}
		<ShardDetail data={{ ...data, ...runtimeData }} />
	{/key}
{:catch}
	<p role="alert">Unable to load server status. Please refresh the page.</p>
{/await}
