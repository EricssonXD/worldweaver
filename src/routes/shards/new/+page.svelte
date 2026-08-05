<script lang="ts">
	import { goto } from '$app/navigation';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import * as Field from '$lib/components/ui/field';
	import { Separator } from '$lib/components/ui/separator';
	import { untrack } from 'svelte';
	import { Package } from '@lucide/svelte';
	import { DEFAULT_INIT_MEMORY_MB, DEFAULT_MODDED_INIT_MEMORY_MB, JAVA_VERSION_OPTIONS } from '$lib/shared/constants';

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
	let driver = $state(untrack(() => data.selectedDriver || data.drivers[0]?.id || 'minecraft.paper'));
	let selected = $state<SelectedModpack | null>(untrack(() => data.selectedModpack));
	let modpackUrl = $state('');
	let modpackUrlError = $state<string | null>(null);
	let gameVersions = $state<string[]>(['LATEST']);
	let gameVersionsError = $state<string | null>(null);
	let isModpack = $derived(driver === 'minecraft.modpack');
	let isMinecraftDriver = $derived(driver.startsWith('minecraft.'));
	let defaultMemoryMb = $derived(isModpack ? 8192 : 4096);
	let defaultInitMemoryMb = $derived(isModpack ? DEFAULT_MODDED_INIT_MEMORY_MB : DEFAULT_INIT_MEMORY_MB);
	let isModded = $derived(isModpack);

	function pickerHref(): string {
		return '/shards/new/modpacks';
	}

	async function useModpackUrl() {
		const value = modpackUrl.trim();
		if (!value) {
			modpackUrlError = 'Enter a modpack project URL.';
			return;
		}
		modpackUrlError = null;
		await goto(`${pickerHref()}?url=${encodeURIComponent(value)}`);
	}

	async function loadGameVersions() {
		try {
			const res = await fetch('/shards/new/modrinth/game-versions');
			const body = await res.json();
			if (res.ok && Array.isArray(body.versions)) gameVersions = ['LATEST', ...body.versions];
			else gameVersionsError = body.message ?? 'Could not load Minecraft versions';
		} catch {
			gameVersionsError = 'Could not load Minecraft versions';
		}
	}

	void loadGameVersions();
</script>

<div class="mx-auto max-w-2xl p-6">
	<a href="/shards" class="mb-4 inline-block text-sm text-muted-foreground hover:underline">&larr; Back to Shards</a>

	<Card.Root>
		<Card.Header>
			<Card.Title>Create Minecraft Shard</Card.Title>
			<Card.Description>Choose a server type, then configure the server.</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if form?.message}<div class="mb-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">{form.message}</div>{/if}

			<form method="post" class="space-y-4">
				<Field.Field>
					<Field.FieldLabel for="driver">Server Type</Field.FieldLabel>
					<select id="driver" name="driver" bind:value={driver} onchange={() => (selected = null)} class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
						{#each data.drivers as d}<option value={d.id}>{d.displayName}</option>{/each}
					</select>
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
							<div class="flex items-center gap-3 rounded-md border p-3">
								<div class="relative flex size-12 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Package size={18} />{#if selected.iconUrl}<img src={selected.iconUrl} alt="" class="absolute inset-0 size-12 rounded-md object-cover" onerror={(event) => event.currentTarget.remove()} />{/if}</div>
								<div class="min-w-0 flex-1"><p class="truncate text-sm font-medium">{selected.title}</p><p class="text-xs text-muted-foreground">{selected.platform} · {selected.versionNumber}</p></div>
								<a href={pickerHref()} class="text-sm text-muted-foreground hover:underline">Change</a>
							</div>
						{:else}
							<div class="flex flex-col gap-2 sm:flex-row">
								<Input id="modpack-url" bind:value={modpackUrl} aria-describedby="modpack-url-help" placeholder="https://modrinth.com/modpack/..." autocomplete="url" />
								<Button type="button" disabled={!modpackUrl.trim()} onclick={() => void useModpackUrl()}>Use URL</Button>
							</div>
							{#if modpackUrlError}<p class="text-sm text-destructive" role="alert">{modpackUrlError}</p>{/if}
							<Field.FieldDescription id="modpack-url-help">Supports Modrinth, CurseForge, and FTB project pages. Examples: modrinth.com/modpack/pack, curseforge.com/minecraft/modpacks/pack, or feed-the-beast.com/modpacks/127_pack. CurseForge requires CF_API_KEY. Or <a href={pickerHref()} class="underline">search modpacks</a>.</Field.FieldDescription>
						{/if}
					</Field.Field>
				{:else}
					<Field.Field><Field.FieldLabel for="minecraftVersion">Minecraft Version</Field.FieldLabel><select id="minecraftVersion" name="minecraftVersion" required class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">{#each gameVersions as version}<option value={version}>{version === 'LATEST' ? 'Latest release' : version}</option>{/each}</select>{#if gameVersionsError}<Field.FieldDescription>{gameVersionsError} — using Latest release.</Field.FieldDescription>{/if}</Field.Field>
				{/if}

				{#if isMinecraftDriver}
					<Field.Field>
						<Field.FieldLabel for="javaVersion">Java Version</Field.FieldLabel>
						<select id="javaVersion" name="javaVersion" class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">
							{#each JAVA_VERSION_OPTIONS as version}
								<option value={version}>{version === 'auto' ? 'Auto (recommended)' : `Java ${version}`}</option>
							{/each}
						</select>
						<Field.FieldDescription>Auto selects a compatible Java image from the Minecraft version. Override it for unusual modpacks.</Field.FieldDescription>
					</Field.Field>
				{/if}

				<Field.FieldGroup class="gap-4">
					<Field.Field><Field.FieldLabel for="displayName">Display Name</Field.FieldLabel><Input id="displayName" name="displayName" required placeholder="My Survival World" /></Field.Field>
					<Field.Field><Field.FieldLabel for="slug">Folder Slug</Field.FieldLabel><Input id="slug" name="slug" required placeholder="my-survival-world" /><Field.FieldDescription>Lowercase letters, numbers, and hyphens</Field.FieldDescription></Field.Field>
				</Field.FieldGroup>
				{#if isModded}<input type="hidden" name="minecraftVersion" value="LATEST" />{/if}
				<Separator />
				<Field.FieldGroup class="gap-4">
					<Field.Field><Field.FieldLabel for="memoryMb">Maximum memory (MB)</Field.FieldLabel><Field.FieldDescription>{defaultMemoryMb / 1024} GB maximum default; adjust as needed.</Field.FieldDescription><Input id="memoryMb" name="memoryMb" type="number" value={defaultMemoryMb} min="256" max="65536" /></Field.Field>
					<Field.Field><Field.FieldLabel for="initMemoryMb">Initial memory (MB)</Field.FieldLabel><Field.FieldDescription>{defaultInitMemoryMb / 1024} GB initial default; must be below maximum.</Field.FieldDescription><Input id="initMemoryMb" name="initMemoryMb" type="number" value={defaultInitMemoryMb} min="256" max="65536" /></Field.Field>
					<Field.Field><Field.FieldLabel for="cpuLimit">CPU Cores</Field.FieldLabel><Input id="cpuLimit" name="cpuLimit" type="number" value="2" min="1" max="64" /></Field.Field>
					<Field.Field><Field.FieldLabel for="port">Port (0 = auto)</Field.FieldLabel><Input id="port" name="port" type="number" value="0" min="0" max="65535" /></Field.Field>
				</Field.FieldGroup>
				<Separator />
				<Field.FieldGroup class="gap-4"><label class="flex items-center gap-2"><input type="checkbox" name="onlineMode" checked /><span class="text-sm">Online Mode</span></label><label class="flex items-center gap-2"><input type="checkbox" name="whitelistEnabled" /><span class="text-sm">Enable Whitelist</span></label></Field.FieldGroup>
				<div class="pt-4"><Button type="submit">Create Shard</Button></div>
			</form>
		</Card.Content>
	</Card.Root>
</div>
