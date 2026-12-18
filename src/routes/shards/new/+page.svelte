<script lang="ts">
	import { enhance } from '$app/forms';
	import { ArrowLeft } from '@lucide/svelte';
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { FormPending } from '$lib/client/form-pending.svelte';
	import { goto } from '$app/navigation';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import * as Field from '$lib/components/ui/field';
	import * as Select from '$lib/components/ui/select';
	import { Separator } from '$lib/components/ui/separator';
	import { Switch } from '$lib/components/ui/switch';
	import SettingsRow from '$lib/components/settings-row.svelte';
	import { untrack } from 'svelte';
	import { Link as LinkIcon, Package, Search as SearchIcon } from '@lucide/svelte';
	import { DEFAULT_INIT_MEMORY_MB, DEFAULT_MODDED_INIT_MEMORY_MB, DEFAULT_MEMORY_MB, DEFAULT_MODDED_MEMORY_MB, JAVA_VERSION_OPTIONS, MODDED_MINECRAFT_DRIVER_IDS } from '$lib/shared/constants';
	import { fetchMinecraftVersions, minecraftVersionLabel } from '$lib/shared/minecraft-options';

	type SelectedModpack = {
	platform: string;
	projectId: string;
	slug: string;
	title: string;
	iconUrl: string;
	versionId: string;
	versionNumber: string;
};
	let { data, form } = $props();
	const pending = new FormPending();
	let driver = $state(untrack(() => data.selectedDriver || data.drivers[0]?.id || 'minecraft.paper'));
	let displayName = $state(untrack(() => data.draft.displayName));
	let slug = $state(untrack(() => data.draft.slug));
	let minecraftVersion = $state(untrack(() => data.draft.minecraftVersion));
	let javaVersion = $state(untrack(() => data.draft.javaVersion));
	let memoryMb = $state(untrack(() => data.draft.memoryMb));
	let initMemoryMb = $state(untrack(() => data.draft.initMemoryMb));
	let cpuLimit = $state(untrack(() => data.draft.cpuLimit));
	let port = $state(untrack(() => data.draft.port));
	let onlineMode = $state(untrack(() => data.draft.onlineMode));
	let whitelistEnabled = $state(untrack(() => data.draft.whitelistEnabled));
	let selected = $state<SelectedModpack | null>(untrack(() => data.selectedModpack));
	let modpackUrl = $state('');
	let modpackUrlError = $state<string | null>(null);
	let gameVersions = $state<string[]>(['LATEST']);
	let gameVersionsError = $state<string | null>(null);
	let isModpack = $derived(driver === 'minecraft.modpack');
	let isMinecraftDriver = $derived(driver.startsWith('minecraft.'));
	let isModded = $derived(isModpack || MODDED_MINECRAFT_DRIVER_IDS.includes(driver));
	let defaultMemoryMb = $derived(isModded ? DEFAULT_MODDED_MEMORY_MB : DEFAULT_MEMORY_MB);
	let defaultInitMemoryMb = $derived(isModded ? DEFAULT_MODDED_INIT_MEMORY_MB : DEFAULT_INIT_MEMORY_MB);

	function pickerHref(): string {
		const params = new URLSearchParams({
			driver: 'minecraft.modpack',
			displayName,
			slug,
			minecraftVersion,
			javaVersion,
			memoryMb,
			initMemoryMb,
			cpuLimit,
			port,
			onlineMode: onlineMode ? 'on' : 'off',
			whitelistEnabled: whitelistEnabled ? 'on' : 'off'
		});
		return `/shards/new/modpacks?${params}`;
	}

	async function useModpackUrl() {
		const value = modpackUrl.trim();
		if (!value) {
			modpackUrlError = 'Enter a modpack project URL.';
			return;
		}
		modpackUrlError = null;
		const params = new URLSearchParams(pickerHref().split('?')[1]);
		params.set('url', value);
		await goto(`/shards/new/modpacks?${params}`);
	}

	async function loadGameVersions() {
		const result = await fetchMinecraftVersions(fetch, minecraftVersion);
		gameVersions = result.versions;
		gameVersionsError = result.error;
	}

	void loadGameVersions();
</script>

<svelte:head><title>New server · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-3xl p-4 sm:p-6">
	<a href="/shards" class="mb-4 inline-flex items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground"><ArrowLeft class="size-3.5" aria-hidden="true" />All servers</a>

	<div class="mb-6">
		<h1 class="text-2xl font-semibold">Create a Minecraft server</h1>
		<p class="text-sm text-muted-foreground">Choose a server type, then configure the server.</p>
	</div>

	<Card.Root>
		<Card.Content>
			{#if form?.message}<div class="mb-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">{form.message}</div>{/if}

			<form method="post" use:enhance={pending.enhance('create', undefined, { success: 'Server created. Setup is starting…', error: false })} class="flex flex-col gap-4">
				<Field.Field>
					<Field.FieldLabel for="driver">Server Type</Field.FieldLabel>
					<Select.Root type="single" name="driver" items={data.drivers.map((item) => ({ value: item.id, label: item.displayName }))} bind:value={driver} onValueChange={() => (selected = null)}>
						<Select.Trigger id="driver" class="w-full" aria-label="Server Type"><Select.Value placeholder="Select server type" /></Select.Trigger>
						<Select.Content>
							{#if data.drivers.length === 0}
								<Select.Empty>No server types are available.</Select.Empty>
							{:else}
								{#each data.drivers as d}<Select.Item value={d.id} label={d.displayName}>{d.displayName}</Select.Item>{/each}
							{/if}
						</Select.Content>
					</Select.Root>
				</Field.Field>

				{#if driver === 'minecraft.modpack'}
					<Field.Field>
						<Field.FieldLabel for="modpack-url">Modpack</Field.FieldLabel>
						{#if selected}
							<input type="hidden" name="modpackPlatform" value={selected.platform} />
							<input type="hidden" name="modpackProjectId" value={selected.projectId} />
							<input type="hidden" name="modpackVersionId" value={selected.versionId} />
							{#if selected.platform === 'curseforge'}
								<input type="hidden" name="curseforgeProjectId" value={selected.projectId} />
								<input type="hidden" name="curseforgeSlug" value={selected.slug} />
								<input type="hidden" name="curseforgeFileId" value={selected.versionId} />
							{:else if selected.platform === 'ftb'}
								<input type="hidden" name="ftbModpackId" value={selected.projectId} />
								<input type="hidden" name="ftbVersionId" value={selected.versionId} />
							{/if}
							<div class="flex items-center gap-3 rounded-2xl border p-3">
								<div class="relative flex size-12 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Package size={18} />{#if selected.iconUrl}<img src={selected.iconUrl} alt="" class="absolute inset-0 size-12 rounded-md object-cover" onerror={(event) => event.currentTarget.remove()} />{/if}</div>
								<div class="min-w-0 flex-1"><p class="truncate text-sm font-medium">{selected.title}</p><p class="text-xs text-muted-foreground">{selected.platform} · {selected.versionNumber}</p></div>
								<a href={pickerHref()} class="text-sm text-muted-foreground hover:underline">Change</a>
							</div>
						{:else}
							<div class="grid gap-3 sm:grid-cols-2">
								<div class="rounded-2xl border p-4">
									<div class="flex items-start gap-3">
										<div class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"><SearchIcon size={17} /></div>
										<div><h3 class="font-medium">Search modpacks</h3><p class="mt-1 text-sm text-muted-foreground">Browse Modrinth, CurseForge, and FTB packs.</p></div>
									</div>
									<Button href={pickerHref()} variant="outline" class="mt-4 w-full">Browse modpacks</Button>
								</div>
								<div class="rounded-2xl border p-4">
									<div class="flex items-start gap-3">
										<div class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"><LinkIcon size={17} /></div>
										<div><h3 class="font-medium">Use a project URL</h3><p class="mt-1 text-sm text-muted-foreground">Paste a Modrinth, CurseForge, or FTB project page.</p></div>
									</div>
									<div class="mt-4 flex flex-col gap-2 sm:flex-row">
										<Input id="modpack-url" bind:value={modpackUrl} aria-describedby="modpack-url-help" placeholder="https://modrinth.com/modpack/…" autocomplete="url" />
										<Button type="button" disabled={!modpackUrl.trim()} onclick={() => void useModpackUrl()}>Continue</Button>
									</div>
									{#if modpackUrlError}<p class="mt-2 text-sm text-destructive" role="alert">{modpackUrlError}</p>{/if}
									<Field.FieldDescription id="modpack-url-help">CurseForge requires an API key in Settings.</Field.FieldDescription>
								</div>
							</div>
						{/if}
					</Field.Field>
				{:else}
					<Field.Field>
						<Field.FieldLabel for="minecraftVersion">Minecraft Version</Field.FieldLabel>
						<Select.Root type="single" name="minecraftVersion" items={gameVersions.map((version) => ({ value: version, label: minecraftVersionLabel(version) }))} bind:value={minecraftVersion}>
							<Select.Trigger id="minecraftVersion" class="w-full" aria-label="Minecraft Version"><Select.Value /></Select.Trigger>
							<Select.Content>
								{#if gameVersions.length === 0}
									<Select.Empty>No Minecraft versions are available.</Select.Empty>
								{:else}
									{#each gameVersions as version}<Select.Item value={version} label={minecraftVersionLabel(version)}>{minecraftVersionLabel(version)}</Select.Item>{/each}
								{/if}
							</Select.Content>
						</Select.Root>
						{#if gameVersionsError}<Field.FieldDescription>{gameVersionsError} — using Latest release.</Field.FieldDescription>{/if}
					</Field.Field>
				{/if}

				{#if isMinecraftDriver}
					<Field.Field>
						<Field.FieldLabel for="javaVersion">Java Version</Field.FieldLabel>
						<Select.Root type="single" name="javaVersion" items={JAVA_VERSION_OPTIONS.map((version) => ({ value: version, label: version === 'auto' ? 'Auto (recommended)' : `Java ${version}` }))} bind:value={javaVersion}>
							<Select.Trigger id="javaVersion" class="w-full" aria-label="Java Version"><Select.Value /></Select.Trigger>
							<Select.Content>
								{#each JAVA_VERSION_OPTIONS as version}<Select.Item value={version} label={version === 'auto' ? 'Auto (recommended)' : `Java ${version}`}>{version === 'auto' ? 'Auto (recommended)' : `Java ${version}`}</Select.Item>{/each}
							</Select.Content>
						</Select.Root>
						<Field.FieldDescription>Auto selects a compatible Java image from the Minecraft version. Override it for unusual modpacks.</Field.FieldDescription>
					</Field.Field>
				{/if}

				<Field.FieldGroup class="grid gap-4 sm:grid-cols-2">
					<Field.Field><Field.FieldLabel for="displayName">Display name</Field.FieldLabel><Input id="displayName" name="displayName" bind:value={displayName} required placeholder="My Survival World" /></Field.Field>
					<Field.Field><Field.FieldLabel for="slug">Folder slug</Field.FieldLabel><Input id="slug" name="slug" bind:value={slug} required placeholder="my-survival-world" /><Field.FieldDescription>Lowercase letters, numbers, and hyphens</Field.FieldDescription></Field.Field>
				</Field.FieldGroup>
				{#if isModded}<input type="hidden" name="minecraftVersion" value="LATEST" />{/if}
				<Separator />
				<Field.FieldSet>
					<Field.FieldLegend variant="label">Resources</Field.FieldLegend>
					<Field.FieldDescription>Defaults: {defaultMemoryMb / 1024} GB maximum, {defaultInitMemoryMb / 1024} GB initial (must be below maximum).</Field.FieldDescription>
					<div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
						<Field.Field><Field.FieldLabel for="memoryMb">Max memory (MB)</Field.FieldLabel><Input id="memoryMb" name="memoryMb" type="number" bind:value={memoryMb} min="256" max="65536" class="tabular-nums" /></Field.Field>
						<Field.Field><Field.FieldLabel for="initMemoryMb">Initial (MB)</Field.FieldLabel><Input id="initMemoryMb" name="initMemoryMb" type="number" bind:value={initMemoryMb} min="256" max="65536" class="tabular-nums" /></Field.Field>
						<Field.Field><Field.FieldLabel for="cpuLimit">CPU cores</Field.FieldLabel><Input id="cpuLimit" name="cpuLimit" type="number" bind:value={cpuLimit} min="1" max="64" class="tabular-nums" /></Field.Field>
						<Field.Field><Field.FieldLabel for="port">Port (0 = auto)</Field.FieldLabel><Input id="port" name="port" type="number" bind:value={port} min="0" max="65535" class="tabular-nums" /></Field.Field>
					</div>
				</Field.FieldSet>
				<Separator />
				<div class="-my-3 divide-y">
					<SettingsRow label="Online mode" for="onlineMode" description="Players must sign in with a Minecraft account.">
						<Switch id="onlineMode" bind:checked={onlineMode} />
						<!-- The server treats a missing field as on, so off must be posted explicitly. -->
						<input type="hidden" name="onlineMode" value={onlineMode ? 'on' : 'off'} />
					</SettingsRow>
					<SettingsRow label="Whitelist" for="whitelistEnabled" description="Only players on the whitelist can join.">
						<Switch id="whitelistEnabled" name="whitelistEnabled" bind:checked={whitelistEnabled} />
					</SettingsRow>
				</div>
				<div class="pt-2"><SubmitButton pending={pending.is('create')} pendingLabel="Creating…">Create server</SubmitButton></div>
			</form>
		</Card.Content>
	</Card.Root>
</div>
