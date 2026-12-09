<script lang="ts">
	import { enhance } from '$app/forms';
	import { onMount } from 'svelte';
	import * as Card from '$lib/components/ui/card';
	import * as Select from '$lib/components/ui/select';
	import { Input } from '$lib/components/ui/input';
	import ShardNavigation from '$lib/components/shard-navigation.svelte';
	import ShardExtraMods from '$lib/components/shard-extra-mods.svelte';
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { FormPending } from '$lib/client/form-pending.svelte';
	import { JAVA_VERSION_OPTIONS } from '$lib/shared/constants';

	let { data } = $props();
	let shard = $derived(data.shard);
	let mods = $derived(data.mods);
	let port = $state((() => data.shard.port)());
	let memoryMb = $state((() => data.shard.memoryMb)());
	let initMemoryMb = $state((() => data.shard.initMemoryMb)());
	let javaVersion = $state((() => data.shard.javaVersion ?? 'auto')());
	let targetVersionId = $state<string | undefined>(undefined);
	let autoRestart = $state((() => data.shard.autoRestart)());
	const pending = new FormPending();
	const savedToast = { success: (data?: Record<string, unknown>) => (data?.restarted ? 'Saved and restarted the server' : 'Saved'), error: false as const };
	const modToast = { success: (data?: Record<string, unknown>) => (data?.restarted ? 'Mod changed and server restarted' : 'Mod changed'), error: false as const };
	let errorMessage = $state<string | null>(null);
	let updateVersions = $state<{ versionId: string; versionNumber: string; gameVersions: string[]; loader: string | null }[]>([]);
	let updateError = $state<string | null>(null);

	async function loadUpdateVersions() {
		if (!shard.modrinth) return;
		try {
			const response = await fetch(
				`/shards/new/modrinth/versions?project=${encodeURIComponent(shard.modrinth.projectId)}&platform=modrinth`
			);
			const body = await response.json();
			if (!response.ok) {
				updateError = body.message ?? 'Could not load versions';
				return;
			}
			updateVersions = body.filter(
				(version: { versionId: string }) => version.versionId !== shard.modrinth?.currentVersionId
			);
		} catch {
			updateError = 'Could not load versions — catalog unreachable';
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

	const submitToggleMod = () => {
		return async ({ result, update }: { result: { type: string; data?: unknown }; update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void> }) => {
			errorMessage = null;
			if (result.type === 'failure') {
				errorMessage = (result.data as { message?: string })?.message ?? 'Could not toggle mod';
			}
			await update({ reset: false, invalidateAll: true });
		};
	};

	onMount(() => {
		void loadUpdateVersions();
	});
</script>

<svelte:head><title>Settings · {shard.displayName} · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-6xl p-4 sm:p-6">
	<ShardNavigation />

	<div class="mb-6">
		<h1 class="text-2xl font-semibold">Settings</h1>
		<p class="text-sm text-muted-foreground">Configuration for {shard.displayName}</p>
	</div>

	{#if errorMessage}
		<p class="mb-4 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{errorMessage}</p>
	{/if}

	<section aria-labelledby="runtime-heading" class="mb-6">
		<h2 id="runtime-heading" class="mb-3 text-lg font-medium">Runtime</h2>
		<div class="grid gap-4 lg:grid-cols-2">
			<Card.Root>
				<Card.Header>
					<Card.Title>Connection port</Card.Title>
					<Card.Description>Changing the port restarts the shard when it is running. Players must connect using the new port.</Card.Description>
				</Card.Header>
				<Card.Content>
					<form method="post" action={`/shards/${shard.id}?/updatePort`} use:enhance={pending.enhance('port', submitAction, savedToast)} class="flex items-end gap-3">
						<div class="flex-1">
							<label for="port" class="mb-1 block text-sm font-medium">Game server port</label>
							<Input id="port" name="port" type="number" bind:value={port} min="1" max="65535" required />
						</div>
						<SubmitButton variant="outline" pending={pending.is('port')} pendingLabel="Saving…">Save port</SubmitButton>
					</form>
				</Card.Content>
			</Card.Root>
			<Card.Root>
				<Card.Header>
					<Card.Title>Memory allocation</Card.Title>
					<Card.Description>Applying a new value restarts the shard when it is running.</Card.Description>
				</Card.Header>
				<Card.Content>
					<form method="post" action={`/shards/${shard.id}?/updateMemory`} use:enhance={pending.enhance('memory', submitAction, savedToast)} class="flex flex-col gap-3 sm:flex-row sm:items-end">
						<div class="flex-1">
							<label for="memoryMb" class="mb-1 block text-sm font-medium">Maximum memory (MB)</label>
							<Input id="memoryMb" name="memoryMb" type="number" bind:value={memoryMb} min="256" max="65536" required />
							<p class="mt-1 text-xs text-muted-foreground tabular-nums">{(memoryMb / 1024).toFixed(1)} GB maximum</p>
						</div>
						<div class="flex-1">
							<label for="initMemoryMb" class="mb-1 block text-sm font-medium">Initial memory (MB)</label>
							<Input id="initMemoryMb" name="initMemoryMb" type="number" bind:value={initMemoryMb} min="256" max="65536" required />
							<p class="mt-1 text-xs text-muted-foreground tabular-nums">{(initMemoryMb / 1024).toFixed(1)} GB initial; below maximum</p>
						</div>
						<SubmitButton variant="outline" pending={pending.is('memory')} pendingLabel="Saving…">Save memory</SubmitButton>
					</form>
				</Card.Content>
			</Card.Root>

			{#if shard.javaVersion !== null}
				<Card.Root>
					<Card.Header>
						<Card.Title>Java version</Card.Title>
						<Card.Description>Auto chooses the image from the Minecraft version. Manual overrides help with older modpacks.</Card.Description>
					</Card.Header>
					<Card.Content>
						<form method="post" action={`/shards/${shard.id}?/updateJavaVersion`} use:enhance={pending.enhance('java', submitAction, savedToast)} class="flex items-end gap-3">
							<Select.Root type="single" name="javaVersion" items={JAVA_VERSION_OPTIONS.map((version) => ({ value: version, label: version === 'auto' ? 'Auto (recommended)' : `Java ${version}` }))} bind:value={javaVersion}>
								<Select.Trigger id="javaVersion" class="flex-1" aria-label="Java Version"><Select.Value /></Select.Trigger>
								<Select.Content>
									{#each JAVA_VERSION_OPTIONS as version}<Select.Item value={version} label={version === 'auto' ? 'Auto (recommended)' : `Java ${version}`}>{version === 'auto' ? 'Auto (recommended)' : `Java ${version}`}</Select.Item>{/each}
								</Select.Content>
							</Select.Root>
							<SubmitButton variant="outline" pending={pending.is('java')} pendingLabel="Saving…">Save</SubmitButton>
						</form>
					</Card.Content>
				</Card.Root>
			{/if}

			<Card.Root>
				<Card.Header>
					<Card.Title>Restart policy</Card.Title>
					<Card.Description>Automatically restart the container after an unexpected exit.</Card.Description>
				</Card.Header>
				<Card.Content>
					<form method="post" action={`/shards/${shard.id}?/setAutoRestart`} use:enhance={pending.enhance('autoRestart', submitAction, savedToast)}>
						<label class="flex cursor-pointer items-center gap-2 text-sm">
							<input name="autoRestart" type="checkbox" checked={autoRestart} disabled={pending.is('autoRestart')} onchange={(event) => event.currentTarget.form?.requestSubmit()} />
							Auto-restart server
						</label>
					</form>
				</Card.Content>
			</Card.Root>
		</div>
	</section>

	<section aria-labelledby="details-heading" class="mb-6">
		<h2 id="details-heading" class="mb-3 text-lg font-medium">Shard details</h2>
		<Card.Root>
			<Card.Content class="grid gap-4 p-5 text-sm sm:grid-cols-2 lg:grid-cols-3">
				<div><p class="text-muted-foreground">Driver</p><p class="font-medium">{shard.driver}</p></div>
				<div><p class="text-muted-foreground">Game version</p><p class="font-medium">{shard.game.version ?? 'Unknown'}</p></div>
				<div><p class="text-muted-foreground">CPU limit</p><p class="font-medium tabular-nums">{shard.cpuLimit}</p></div>
				<div><p class="text-muted-foreground">Process limit</p><p class="font-medium tabular-nums">{shard.pidsLimit}</p></div>
				<div><p class="text-muted-foreground">Online mode</p><p class="font-medium">{shard.game.onlineMode === undefined ? 'Unknown' : shard.game.onlineMode ? 'Enabled' : 'Disabled'}</p></div>
				<div><p class="text-muted-foreground">Whitelist</p><p class="font-medium">{shard.game.whitelistEnabled === undefined ? 'Unknown' : shard.game.whitelistEnabled ? 'Enabled' : 'Disabled'}</p></div>
			</Card.Content>
		</Card.Root>
	</section>

	{#if shard.modrinth || shard.driver === 'minecraft.curseforge'}
		<section aria-labelledby="modpack-heading" class="mb-6">
			<h2 id="modpack-heading" class="mb-3 text-lg font-medium">Modpack</h2>
			{#if shard.modrinth}
			<Card.Root class="mb-4">
				<Card.Header>
					<Card.Title>Update Modpack</Card.Title>
					<Card.Description>A pre-update backup is created automatically before installation.</Card.Description>
				</Card.Header>
				<Card.Content>
					{#if updateError}
						<p class="mb-3 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{updateError}</p>
					{/if}
					<form method="post" action={`/shards/${shard.id}?/update`} use:enhance={pending.enhance('update', submitAction, { success: 'Modpack update started', error: false })} class="flex flex-col gap-3 sm:flex-row sm:items-end">
						<div class="flex-1">
							<label for="updateVersion" class="mb-1 block text-sm font-medium">Target version</label>
							<Select.Root type="single" name="targetVersionId" items={updateVersions.map((version) => ({ value: version.versionId, label: `${version.versionNumber} · ${version.loader ?? 'auto'} · MC ${version.gameVersions?.[0] ?? '?'}` }))} bind:value={targetVersionId} required>
								<Select.Trigger id="updateVersion" class="w-full" aria-label="Target version"><Select.Value placeholder="Select a version…" /></Select.Trigger>
								<Select.Content>
									{#if updateVersions.length === 0}
										<Select.Empty>No newer versions are available.</Select.Empty>
									{:else}
										{#each updateVersions as version}
											<Select.Item value={version.versionId} label={`${version.versionNumber} · ${version.loader ?? 'auto'} · MC ${version.gameVersions?.[0] ?? '?'}`}>{version.versionNumber} · {version.loader ?? 'auto'} · MC {version.gameVersions?.[0] ?? '?'}</Select.Item>
										{/each}
									{/if}
								</Select.Content>
							</Select.Root>
						</div>
						<SubmitButton variant="outline" disabled={updateVersions.length === 0 || data.extraMods.files.length > 0 || data.extraMods.awaitingCleanup} pending={pending.is('update')} pendingLabel="Updating…">Update modpack</SubmitButton>
					</form>
					{#if data.extraMods.files.length || data.extraMods.awaitingCleanup}
						<p class="mt-2 text-sm text-muted-foreground">Remove extra mods and resolve any unverified runtime copies before updating.</p>
					{/if}
				</Card.Content>
			</Card.Root>
			{/if}

			<Card.Root>
				<Card.Header>
					<Card.Title>Mods</Card.Title>
					<Card.Description>Disabling a mod restarts a running shard to apply the change.</Card.Description>
				</Card.Header>
				<Card.Content class="flex flex-col gap-4">
					{#if data.extraMods.enabled}
						<ShardExtraMods shardId={shard.id} extra={data.extraMods} />
					{:else}
						<p class="text-sm text-muted-foreground">Extra mods require an exact pack release on a managed Minecraft image.</p>
					{/if}
					<h3 class="text-sm font-medium">Pack mods</h3>
					{#if mods.length === 0}
						<p class="text-sm text-muted-foreground">No mods found yet. Start the shard once to install the modpack.</p>
					{:else}
						<ul class="divide-y divide-border">
							{#each mods as mod (mod.filename)}
								<li class="flex items-center justify-between gap-3 py-2">
									<span class="truncate font-mono text-sm" title={mod.filename}>{mod.filename}</span>
									<form method="post" action={`/shards/${shard.id}?/toggleMod`} use:enhance={pending.enhance(`mod:${mod.filename}`, submitToggleMod, modToast)}>
										<input type="hidden" name="filename" value={mod.filename} />
										<label class="flex cursor-pointer select-none items-center gap-2 text-sm">
											<input type="checkbox" checked={mod.disabled} disabled={pending.is(`mod:${mod.filename}`)} onchange={(event) => event.currentTarget.form?.requestSubmit()} />
											<span>{mod.disabled ? 'Disabled' : 'Enabled'}</span>
										</label>
									</form>
								</li>
							{/each}
						</ul>
					{/if}
				</Card.Content>
			</Card.Root>
		</section>
	{/if}

	<section aria-labelledby="danger-heading">
		<h2 id="danger-heading" class="mb-3 text-lg font-medium text-destructive">Danger zone</h2>
		<Card.Root class="ring-destructive/40">
			<Card.Header>
				<Card.Title>Delete shard</Card.Title>
				<Card.Description>Moves this server and its files to Trash. You can purge it from there.</Card.Description>
			</Card.Header>
			<Card.Content>
				<form method="post" action={`/shards/${shard.id}?/delete`} use:enhance={pending.enhance('delete', undefined, { success: 'Moved to Trash' })} class="flex flex-col gap-3 sm:flex-row sm:items-end">
					<div class="flex-1">
						<label for="confirmSlug" class="mb-1 block text-sm font-medium">Type <code class="font-bold text-destructive">{shard.slug}</code> to confirm</label>
						<Input id="confirmSlug" name="confirmSlug" placeholder={shard.slug} required />
					</div>
					<SubmitButton variant="destructive" pending={pending.is('delete')} pendingLabel="Deleting…">Delete server</SubmitButton>
				</form>
			</Card.Content>
		</Card.Root>
	</section>
</div>
