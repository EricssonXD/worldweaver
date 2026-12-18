<script lang="ts">
	import { enhance } from '$app/forms';
	import { tick } from 'svelte';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import * as Card from '$lib/components/ui/card';
	import * as Select from '$lib/components/ui/select';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Switch } from '$lib/components/ui/switch';
	import ShardNavigation from '$lib/components/shard-navigation.svelte';
	import ShardExtraMods from '$lib/components/shard-extra-mods.svelte';
	import PackMods from '$lib/components/pack-mods.svelte';
	import SettingsRow from '$lib/components/settings-row.svelte';
	import TypedConfirmDialog from '$lib/components/typed-confirm-dialog.svelte';
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { FormPending } from '$lib/client/form-pending.svelte';
	import { JAVA_VERSION_OPTIONS } from '$lib/shared/constants';

	let { data } = $props();
	let shard = $derived(data.shard);
	let shardId = $derived(data.shard.id);
	let modsOpen = $state(false);
	let modData = $state<{ mods: { filename: string; disabled: boolean }[]; extraMods: { enabled: boolean; files: string[]; pack: { minecraft: string; loader: string } | null; error: string; awaitingCleanup: boolean; curseforge: boolean } } | null>(null);
	let modsLoading = $state(false);
	let modsError = $state('');
	let modController: AbortController | undefined;
	let versionsController: AbortController | undefined;

	$effect(() => {
		shardId;
		modsOpen = false;
		modData = null;
		modsLoading = false;
		modsError = '';
		updateVersions = null;
		versionsLoading = false;
		targetVersionId = undefined;
		updateError = null;
		return () => { modController?.abort(); versionsController?.abort(); };
	});

	async function loadMods() {
		modController?.abort();
		const controller = new AbortController();
		modController = controller;
		modsLoading = true;
		modsError = '';
		try {
			const response = await fetch(`/shards/${shard.id}/settings/mods?installed`, { signal: controller.signal, headers: { Accept: 'application/json' }, redirect: 'manual' });
			if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) throw new Error('Could not load mods. Try again.');
			const result = await response.json();
			if (!controller.signal.aborted) modData = result;
		} catch {
			if (!controller.signal.aborted) modsError = 'Could not load mods. Try again.';
		} finally {
			if (!controller.signal.aborted) modsLoading = false;
		}
	}

	function toggleMods() {
		modsOpen = !modsOpen;
		if (modsOpen && !modData && !modsLoading) {
			void loadMods();
		}
	}
	let port = $state((() => data.shard.port)());
	let memoryMb = $state((() => data.shard.memoryMb)());
	let initMemoryMb = $state((() => data.shard.initMemoryMb)());
	let javaVersion = $state((() => data.shard.javaVersion ?? 'auto')());
	let targetVersionId = $state<string | undefined>(undefined);
	let autoRestart = $state((() => data.shard.autoRestart)());
	let autoRestartForm = $state<HTMLFormElement>();
	let deleteOpen = $state(false);
	const pending = new FormPending();
	const restartToast = { success: () => 'Saved. Restart the server to apply', error: false as const };
	const savedToast = { success: (data?: Record<string, unknown>) => (data?.restarted ? 'Saved and restarted the server' : 'Saved'), error: false as const };
	const javaLabel = (version: string) => (version === 'auto' ? 'Auto (recommended)' : `Java ${version}`);
	const versionLabel = (version: { versionNumber: string; loader: string | null; gameVersions: string[] }) => `${version.versionNumber} · ${version.loader ?? 'auto'} · MC ${version.gameVersions?.[0] ?? '?'}`;
	let errorMessage = $state<string | null>(null);
	let updateVersions = $state<{ versionId: string; versionNumber: string; gameVersions: string[]; loader: string | null }[] | null>(null);
	let versionsLoading = $state(false);
	let updateError = $state<string | null>(null);

	async function loadUpdateVersions() {
		if (!shard.modrinth) return;
		versionsController?.abort();
		const controller = new AbortController();
		versionsController = controller;
		versionsLoading = true;
		updateError = null;
		try {
			const response = await fetch(
				`/shards/new/modrinth/versions?project=${encodeURIComponent(shard.modrinth.projectId)}&platform=modrinth`,
				{ signal: controller.signal }
			);
			const body = await response.json();
			if (controller.signal.aborted) return;
			if (!response.ok) {
				updateError = body.message ?? 'Could not load versions';
				return;
			}
			updateVersions = body.filter(
				(version: { versionId: string }) => version.versionId !== shard.modrinth?.currentVersionId
			);
		} catch {
			if (!controller.signal.aborted) updateError = 'Could not load versions — catalog unreachable';
		} finally {
			if (!controller.signal.aborted) versionsLoading = false;
		}
	}

	const submitAction = () => {
		return async ({ result, update }: { result: { type: string; data?: unknown }; update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void> }) => {
			errorMessage = null;
			if (result.type === 'failure') {
				errorMessage = (result.data as { message?: string })?.message ?? 'Settings action failed';
			} else if (result.type === 'success') {
				const action = result.data as { autoRestart?: boolean; port?: number; memoryMb?: number; initMemoryMb?: number; javaVersion?: string; restarted?: boolean };
				if (typeof action.port === 'number') port = action.port;
				if (typeof action.autoRestart === 'boolean') autoRestart = action.autoRestart;
				if (typeof action.memoryMb === 'number') memoryMb = action.memoryMb;
				if (typeof action.initMemoryMb === 'number') initMemoryMb = action.initMemoryMb;
				if (typeof action.javaVersion === 'string') javaVersion = action.javaVersion as (typeof JAVA_VERSION_OPTIONS)[number];
			}
			await update({ reset: false, invalidateAll: true });
		};
	};

</script>

<svelte:head><title>Settings · {shard.displayName} · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-6xl p-4 sm:p-6">
	<ShardNavigation />

	<div class="mb-6 flex flex-col gap-3">
		<div>
			<h1 class="text-2xl font-semibold">Settings</h1>
			<p class="text-sm text-muted-foreground">Configuration for {shard.displayName}</p>
		</div>
		<dl class="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3 lg:grid-cols-6">
			<div class="min-w-0"><dt class="text-xs text-muted-foreground">Driver</dt><dd class="truncate font-medium capitalize">{shard.driver.replace('minecraft.', '').replace('curseforge', 'CurseForge').replace('neoforge', 'NeoForge')}</dd></div>
			<div><dt class="text-xs text-muted-foreground">Game version</dt><dd class="font-medium">{shard.game.version ?? 'Unknown'}</dd></div>
			<div><dt class="text-xs text-muted-foreground">CPU limit</dt><dd class="font-medium tabular-nums">{shard.cpuLimit}</dd></div>
			<div><dt class="text-xs text-muted-foreground">Process limit</dt><dd class="font-medium tabular-nums">{shard.pidsLimit}</dd></div>
			<div><dt class="text-xs text-muted-foreground">Online mode</dt><dd class="font-medium">{shard.game.onlineMode === undefined ? 'Unknown' : shard.game.onlineMode ? 'Enabled' : 'Disabled'}</dd></div>
			<div><dt class="text-xs text-muted-foreground">Whitelist</dt><dd class="font-medium">{shard.game.whitelistEnabled === undefined ? 'Unknown' : shard.game.whitelistEnabled ? 'Enabled' : 'Disabled'}</dd></div>
		</dl>
	</div>

	{#if errorMessage}
		<p class="mb-4 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{errorMessage}</p>
	{/if}

	<section aria-labelledby="runtime-heading" class="mb-6">
		<h2 id="runtime-heading" class="mb-2 text-sm font-medium text-muted-foreground">Runtime</h2>
		<Card.Root class="py-1">
			<Card.Content class="divide-y">
				<SettingsRow label="Game server port" for="port" description="Takes effect on the next restart; a running server is not changed. Players must connect using the new port.">
					<form method="post" action={`/shards/${shard.id}?/updatePort`} use:enhance={pending.enhance('port', submitAction, restartToast)} class="flex items-center gap-2">
						<Input id="port" name="port" type="number" bind:value={port} min="1" max="65535" required class="w-28 tabular-nums" />
						{#if port !== shard.port || pending.is('port')}<SubmitButton size="sm" pending={pending.is('port')} pendingLabel="Saving…">Save</SubmitButton>{/if}
					</form>
				</SettingsRow>
				<SettingsRow label="Memory allocation (MB)" for="memoryMb" description={`Maximum ${(memoryMb / 1024).toFixed(1)} GB, initial ${(initMemoryMb / 1024).toFixed(1)} GB (below maximum). Takes effect on the next restart.`}>
					<form method="post" action={`/shards/${shard.id}?/updateMemory`} use:enhance={pending.enhance('memory', submitAction, restartToast)} class="flex flex-wrap items-center gap-2">
						<label class="flex items-center gap-1.5 text-xs text-muted-foreground">Max<Input id="memoryMb" name="memoryMb" type="number" bind:value={memoryMb} min="256" max="65536" required class="w-24 tabular-nums" aria-label="Maximum memory (MB)" /></label>
						<label class="flex items-center gap-1.5 text-xs text-muted-foreground">Initial<Input id="initMemoryMb" name="initMemoryMb" type="number" bind:value={initMemoryMb} min="256" max="65536" required class="w-24 tabular-nums" aria-label="Initial memory (MB)" /></label>
						{#if memoryMb !== shard.memoryMb || initMemoryMb !== shard.initMemoryMb || pending.is('memory')}<SubmitButton size="sm" pending={pending.is('memory')} pendingLabel="Saving…">Save</SubmitButton>{/if}
					</form>
				</SettingsRow>
				{#if shard.javaVersion !== null}
					<SettingsRow label="Java version" for="javaVersion" description="Auto picks the image from the Minecraft version. Override for older modpacks. Takes effect on the next restart.">
						<form method="post" action={`/shards/${shard.id}?/updateJavaVersion`} use:enhance={pending.enhance('java', submitAction, restartToast)} class="flex items-center gap-2">
							<Select.Root type="single" name="javaVersion" items={JAVA_VERSION_OPTIONS.map((version) => ({ value: version, label: javaLabel(version) }))} bind:value={javaVersion}>
								<Select.Trigger id="javaVersion" class="w-48" aria-label="Java version"><Select.Value /></Select.Trigger>
								<Select.Content>
									{#each JAVA_VERSION_OPTIONS as version (version)}<Select.Item value={version} label={javaLabel(version)}>{javaLabel(version)}</Select.Item>{/each}
								</Select.Content>
							</Select.Root>
							{#if javaVersion !== shard.javaVersion || pending.is('java')}<SubmitButton size="sm" pending={pending.is('java')} pendingLabel="Saving…">Save</SubmitButton>{/if}
						</form>
					</SettingsRow>
				{/if}
				<SettingsRow label="Auto-restart" for="autoRestart" description="Restart the container after an unexpected exit.">
					<form bind:this={autoRestartForm} method="post" action={`/shards/${shard.id}?/setAutoRestart`} use:enhance={pending.enhance('autoRestart', submitAction, savedToast)}>
						<!-- The switch's hidden input posts "on" when checked, like the old checkbox; wait a tick so it reflects the new state. -->
						<Switch id="autoRestart" name="autoRestart" bind:checked={autoRestart} disabled={pending.is('autoRestart')} onCheckedChange={async () => { await tick(); autoRestartForm?.requestSubmit(); }} />
					</form>
				</SettingsRow>
			</Card.Content>
		</Card.Root>
	</section>

	{#if shard.modrinth || shard.driver === 'minecraft.curseforge'}
		<section aria-labelledby="mods-heading" class="mb-6 flex flex-col gap-4">
			<h2 id="mods-heading" class="-mb-2 text-sm font-medium text-muted-foreground">Modpack</h2>
			<Button variant="outline" size="sm" class="self-start" aria-expanded={modsOpen} aria-controls="mod-management" onclick={toggleMods}>Modify mods…</Button>
			<div id="mod-management" class="flex flex-col gap-4" class:hidden={!modsOpen}>
			{#if modsLoading && !modData}
				<p class="sr-only" role="status">Loading mods…</p>
				<div class="flex flex-col gap-3" aria-hidden="true"><Skeleton class="h-8 w-1/3" /><Skeleton class="h-20 w-full" /><Skeleton class="h-20 w-full" /></div>
			{:else if modsError}
				<p class="text-sm text-destructive" role="alert">{modsError}</p>
				<Button variant="outline" size="sm" class="self-start" onclick={loadMods}>Retry</Button>
			{:else if modData}
			{#if shard.modrinth}
				<Card.Root class="py-1">
					<Card.Content class="divide-y">
						<SettingsRow label="Update modpack" description="A pre-update backup is created automatically before installation.">
							{#if versionsLoading}
								<span role="status" class="sr-only">Checking versions…</span><Skeleton class="h-8 w-48" />
							{:else if !updateVersions?.length}
								<Button variant="outline" size="sm" onclick={loadUpdateVersions}>{updateError ? 'Retry' : 'Check versions'}</Button>
							{:else}
							<form method="post" action={`/shards/${shard.id}?/update`} use:enhance={pending.enhance('update', submitAction, { success: 'Modpack update started', error: false })} class="flex flex-wrap items-center gap-2">
								<Select.Root type="single" name="targetVersionId" items={updateVersions.map((version) => ({ value: version.versionId, label: versionLabel(version) }))} bind:value={targetVersionId} required>
									<Select.Trigger id="updateVersion" class="w-64 max-w-full" aria-label="Target version"><Select.Value placeholder="Select a version…" /></Select.Trigger>
									<Select.Content>
										{#each updateVersions as version (version.versionId)}
											<Select.Item value={version.versionId} label={versionLabel(version)}>{versionLabel(version)}</Select.Item>
										{/each}
									</Select.Content>
								</Select.Root>
								<SubmitButton size="sm" variant="outline" disabled={modsLoading || !targetVersionId || modData.extraMods.files.length > 0 || modData.extraMods.awaitingCleanup} pending={pending.is('update')} pendingLabel="Updating…">Update</SubmitButton>
							</form>
							{/if}
						</SettingsRow>
						{#if updateError}<p class="py-2 text-sm text-destructive" role="alert">{updateError}</p>
						{:else if !versionsLoading && updateVersions?.length === 0}<p class="py-2 text-sm text-muted-foreground" role="status">No other versions are available.</p>{/if}
						{#if modData.extraMods.files.length || modData.extraMods.awaitingCleanup}
							<p class="py-2 text-sm text-muted-foreground">Remove extra mods and resolve any unverified runtime copies before updating.</p>
						{/if}
					</Card.Content>
				</Card.Root>
			{/if}

			<Card.Root size="sm">
				<Card.Header>
					<Card.Title>Pack mods</Card.Title>
					<Card.Description>Switch mods off or on, then apply. Applying restarts a running shard once.</Card.Description>
				</Card.Header>
				<Card.Content>
					{#if modData.mods.length === 0}
						<p class="py-8 text-center text-sm"><strong class="block">No mods found yet.</strong><span class="text-muted-foreground">Start the server once to install the modpack.</span></p>
					{:else}
						<PackMods shardId={shard.id} mods={modData.mods} onRefresh={loadMods} onError={(message) => (errorMessage = message)} />
					{/if}
				</Card.Content>
			</Card.Root>

			<Card.Root size="sm">
				<Card.Content class="flex flex-col gap-3">
					{#if modData.extraMods.enabled}
						<ShardExtraMods shardId={shard.id} extra={modData.extraMods} onRefresh={loadMods} />
					{:else}
						<h3 class="text-sm font-medium">Extra mods</h3>
						<p class="text-sm text-muted-foreground">Extra mods require an exact pack release on a managed Minecraft image.</p>
					{/if}
				</Card.Content>
			</Card.Root>
			{/if}
			</div>
		</section>
	{/if}

	<section aria-labelledby="danger-heading">
		<h2 id="danger-heading" class="mb-2 text-sm font-medium text-destructive">Danger zone</h2>
		<Card.Root class="py-1 ring-destructive/40">
			<Card.Content>
				<SettingsRow label="Delete server" description="Moves this server and its files to Trash. You can purge it from there.">
					<Button variant="destructive" size="sm" onclick={() => (deleteOpen = true)}>Delete server…</Button>
				</SettingsRow>
			</Card.Content>
		</Card.Root>
	</section>
</div>

<TypedConfirmDialog
	bind:open={deleteOpen}
	title={`Delete ${shard.displayName}?`}
	description="The server and its files move to Trash. You can purge them from there."
	action={`/shards/${shard.id}?/delete`}
	expected={shard.slug}
	inputName="confirmSlug"
	submit={pending.enhance('delete', undefined, { success: 'Moved to Trash' })}
	pending={pending.is('delete')}
	confirmLabel="Delete server"
	pendingLabel="Deleting…"
/>
