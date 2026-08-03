<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import * as Field from '$lib/components/ui/field';
	import { Separator } from '$lib/components/ui/separator';
	import { untrack } from 'svelte';
	import { Package } from '@lucide/svelte';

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
	let gameVersions = $state<string[]>(['LATEST']);
	let gameVersionsError = $state<string | null>(null);
	let defaultMemoryMb = $derived(['minecraft.modrinth', 'minecraft.curseforge', 'minecraft.ftb'].includes(driver) ? 8192 : 4096);
	let isModded = $derived(['minecraft.modrinth', 'minecraft.curseforge', 'minecraft.ftb'].includes(driver));

	function pickerHref(): string {
		return `/shards/new/modpacks?platform=${driver === 'minecraft.modrinth' ? 'modrinth' : driver === 'minecraft.curseforge' ? 'curseforge' : 'ftb'}`;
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
			<Card.Description>Choose a platform, then configure the server.</Card.Description>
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

				{#if driver === 'minecraft.modrinth'}
					<Field.Field>
						<Field.FieldLabel>Modrinth Modpack</Field.FieldLabel>
						{#if selected}
							<div class="flex items-center gap-3 rounded-md border p-3">
								<div class="relative flex size-12 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Package size={18} />{#if selected.iconUrl}<img src={selected.iconUrl} alt="" class="absolute inset-0 size-12 rounded-md object-cover" onerror={(event) => event.currentTarget.remove()} />{/if}</div>
								<div class="min-w-0 flex-1"><p class="truncate text-sm font-medium">{selected.title}</p><p class="text-xs text-muted-foreground">{selected.versionNumber}</p></div>
								<a href={pickerHref()} class="text-sm text-muted-foreground hover:underline">Change</a>
							</div>
							<input type="hidden" name="modpackProjectId" value={selected.projectId} />
							<input type="hidden" name="modpackVersionId" value={selected.versionId} />
						{:else}
							<a href={pickerHref()}><Button type="button" variant="outline">Search Modrinth modpacks</Button></a>
						{/if}
					</Field.Field>
				{:else if driver === 'minecraft.curseforge'}
					{#if selected}
						<input type="hidden" name="curseforgeProjectId" value={selected.projectId} />
						<input type="hidden" name="curseforgeSlug" value={selected.slug} />
						<input type="hidden" name="curseforgeFileId" value={selected.versionId} />
						<div class="flex items-center gap-3 rounded-md border p-3">
							<div class="relative flex size-12 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Package size={18} />{#if selected.iconUrl}<img src={selected.iconUrl} alt="" class="absolute inset-0 size-12 rounded-md object-cover" onerror={(event) => event.currentTarget.remove()} />{/if}</div>
							<div class="min-w-0 flex-1"><p class="truncate text-sm font-medium">{selected.title}</p><p class="text-xs text-muted-foreground">{selected.versionNumber}</p></div>
							<a href={pickerHref()} class="text-sm text-muted-foreground hover:underline">Change</a>
						</div>
					{:else}
						<Field.Field><Field.FieldLabel for="curseforgeSlug">CurseForge Modpack Slug</Field.FieldLabel><Input id="curseforgeSlug" name="curseforgeSlug" placeholder="all-the-mods-8" /><Field.FieldDescription><a href={pickerHref()} class="underline">Search CurseForge</a> or enter a slug manually. CF_API_KEY is required for search and installation.</Field.FieldDescription></Field.Field>
						<Field.Field><Field.FieldLabel for="curseforgeFileId">File ID (optional)</Field.FieldLabel><Input id="curseforgeFileId" name="curseforgeFileId" placeholder="Latest version if empty" /></Field.Field>
					{/if}
				{:else if driver === 'minecraft.ftb'}
					{#if selected}
						<input type="hidden" name="ftbModpackId" value={selected.projectId} /><input type="hidden" name="ftbVersionId" value={selected.versionId} />
						<div class="flex items-center gap-3 rounded-md border p-3">
							<div class="relative flex size-12 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Package size={18} />{#if selected.iconUrl}<img src={selected.iconUrl} alt="" class="absolute inset-0 size-12 rounded-md object-cover" onerror={(event) => event.currentTarget.remove()} />{/if}</div>
							<div class="min-w-0 flex-1"><p class="truncate text-sm font-medium">{selected.title}</p><p class="text-xs text-muted-foreground">{selected.versionNumber}</p></div><a href={pickerHref()} class="text-sm text-muted-foreground hover:underline">Change</a>
						</div>
					{:else}
						<Field.Field><Field.FieldLabel for="ftbModpackId">FTB Modpack ID</Field.FieldLabel><Input id="ftbModpackId" name="ftbModpackId" placeholder="31" /><Field.FieldDescription><a href={pickerHref()} class="underline">Search FTB</a> or enter an ID manually.</Field.FieldDescription></Field.Field>
						<Field.Field><Field.FieldLabel for="ftbVersionId">FTB Version ID (optional)</Field.FieldLabel><Input id="ftbVersionId" name="ftbVersionId" placeholder="Latest version if empty" /></Field.Field>
					{/if}
				{:else}
					<Field.Field><Field.FieldLabel for="minecraftVersion">Minecraft Version</Field.FieldLabel><select id="minecraftVersion" name="minecraftVersion" required class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm">{#each gameVersions as version}<option value={version}>{version === 'LATEST' ? 'Latest release' : version}</option>{/each}</select>{#if gameVersionsError}<Field.FieldDescription>{gameVersionsError} — using Latest release.</Field.FieldDescription>{/if}</Field.Field>
				{/if}

				<Field.FieldGroup class="gap-4">
					<Field.Field><Field.FieldLabel for="displayName">Display Name</Field.FieldLabel><Input id="displayName" name="displayName" required placeholder="My Survival World" /></Field.Field>
					<Field.Field><Field.FieldLabel for="slug">Folder Slug</Field.FieldLabel><Input id="slug" name="slug" required placeholder="my-survival-world" /><Field.FieldDescription>Lowercase letters, numbers, and hyphens</Field.FieldDescription></Field.Field>
				</Field.FieldGroup>
				{#if isModded}<input type="hidden" name="minecraftVersion" value="LATEST" />{/if}
				<Separator />
				<Field.FieldGroup class="gap-4">
					<Field.Field><Field.FieldLabel for="memoryMb">Memory (MB)</Field.FieldLabel><Field.FieldDescription>{defaultMemoryMb / 1024} GB default; adjust as needed.</Field.FieldDescription><Input id="memoryMb" name="memoryMb" type="number" value={defaultMemoryMb} min="256" max="65536" /></Field.Field>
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
