<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import * as Field from '$lib/components/ui/field';
	import { Separator } from '$lib/components/ui/separator';
	import { untrack } from 'svelte';

	let { data, form } = $props();
	let driver = $state(untrack(() => data.drivers[0]?.id ?? 'minecraft.paper'));
	let isModrinth = $derived(driver === 'minecraft.modrinth');
	let isCurseForge = $derived(driver === 'minecraft.curseforge');
	let isFtb = $derived(driver === 'minecraft.ftb');
	let defaultMemoryMb = $derived(isModrinth || isCurseForge || isFtb ? 8192 : 4096);

	// Minecraft versions for Paper/Vanilla (select, not free text)
	let gameVersions = $state<string[]>(['LATEST']);
	let gameVersionsError = $state<string | null>(null);

	// Modrinth pack selection state
	let searchQuery = $state('');
	let searchBusy = $state(false);
	let searchResults = $state<{ projectId: string; slug: string; title: string; description: string }[]>([]);
	let searchError = $state<string | null>(null);
	let selectedProject = $state<{ projectId: string; slug: string; title: string } | null>(null);
	let versions = $state<{ versionId: string; versionNumber: string; releaseDate: string; gameVersions: string[]; loader: string | null }[]>([]);
	let versionsBusy = $state(false);
	// The modpack version declares its Minecraft version — derived from the selection.
	let minecraftVersion = $state('LATEST');

	async function loadGameVersions() {
		try {
			const res = await fetch('/shards/new/modrinth/game-versions');
			const body = await res.json();
			if (res.ok && Array.isArray(body.versions)) {
				gameVersions = ['LATEST', ...body.versions];
			} else {
				gameVersionsError = body.message ?? 'Could not load Minecraft versions';
			}
		} catch {
			gameVersionsError = 'Could not load Minecraft versions';
		}
	}

	async function doSearch() {
		if (!searchQuery.trim() || searchBusy) return;
		searchBusy = true;
		searchError = null;
		try {
			const res = await fetch(`/shards/new/modrinth/search?q=${encodeURIComponent(searchQuery.trim())}`);
			const body = await res.json();
			if (!res.ok) {
				searchError = body.message ?? 'Search failed';
				searchResults = [];
			} else {
				searchResults = body;
			}
		} catch {
			searchError = 'Search failed — catalog unreachable';
			searchResults = [];
		} finally {
			searchBusy = false;
		}
	}

	async function loadVersions() {
		if (!selectedProject) return;
		versions = [];
		versionsBusy = true;
		try {
			const res = await fetch(
				`/shards/new/modrinth/versions?project=${encodeURIComponent(selectedProject.projectId)}`
			);
			const body = await res.json();
			if (!res.ok) {
				searchError = body.message ?? 'Could not load versions';
			} else {
				versions = body;
			}
		} catch {
			searchError = 'Could not load versions';
		} finally {
			versionsBusy = false;
		}
	}

	function selectProject(project: { projectId: string; slug: string; title: string }) {
		selectedProject = project;
		void loadVersions();
	}

	function onVersionSelect(event: Event) {
		const versionId = (event.currentTarget as HTMLSelectElement).value;
		const version = versions.find((v) => v.versionId === versionId);
		// The modpack version declares its Minecraft version — derive it for display.
		minecraftVersion = version?.gameVersions?.[0] ?? 'LATEST';
	}

	// Load the Minecraft version list once for the Paper/Vanilla select.
	void loadGameVersions();
</script>

<div class="p-6 max-w-2xl mx-auto">
	<a href="/shards" class="text-sm text-muted-foreground hover:underline mb-4 inline-block">&larr; Back to Shards</a>

	<Card.Root>
		<Card.Header>
			<Card.Title>Create Minecraft Shard</Card.Title>
			<Card.Description>Start a new Paper Minecraft server</Card.Description>
		</Card.Header>

		<Card.Content>
			{#if form?.message}
				<div class="mb-4 p-3 rounded-md bg-destructive/10 text-destructive text-sm">
					{form.message}
				</div>
			{/if}

			<form method="post" class="space-y-4">
			<Field.Field>
					<Field.FieldLabel for="driver">Server Type</Field.FieldLabel>
					<select
						id="driver"
						name="driver"
						bind:value={driver}
						class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
					>
						{#each data.drivers as d}
							<option value={d.id}>{d.displayName}</option>
						{/each}
					</select>
				</Field.Field>

				{#if isCurseForge}
					<Field.Field>
						<Field.FieldLabel for="curseforgeSlug">CurseForge Modpack Slug</Field.FieldLabel>
						<Input id="curseforgeSlug" name="curseforgeSlug" required placeholder="all-the-mods-8" />
						<Field.FieldDescription>Set CF_API_KEY in Worldweaver's environment when the image requires your own key.</Field.FieldDescription>
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="curseforgeFileId">File ID (optional)</Field.FieldLabel>
						<Input id="curseforgeFileId" name="curseforgeFileId" placeholder="Latest version if empty" />
					</Field.Field>
				{:else if isFtb}
					<Field.Field>
						<Field.FieldLabel for="ftbModpackId">FTB Modpack ID</Field.FieldLabel>
						<Input id="ftbModpackId" name="ftbModpackId" required placeholder="31" />
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="ftbVersionId">FTB Version ID (optional)</Field.FieldLabel>
						<Input id="ftbVersionId" name="ftbVersionId" placeholder="Latest version if empty" />
					</Field.Field>
				{:else if isModrinth}
					<Field.Field>
						<Field.FieldLabel for="searchQuery">Search Modrinth Modpack</Field.FieldLabel>
						<div class="flex gap-2">
							<Input id="searchQuery" bind:value={searchQuery} type="text" placeholder="e.g. Better Minecraft" />
							<Button type="button" variant="outline" onclick={doSearch} disabled={searchBusy}>
								{searchBusy ? 'Searching...' : 'Search'}
							</Button>
						</div>
						<Field.FieldDescription>
							Choose a project, then the exact modpack version. The mod loader and Minecraft version are
							bundled into the modpack version — no separate choices needed.
						</Field.FieldDescription>
					</Field.Field>

					{#if searchError}
						<div class="p-3 rounded-md bg-destructive/10 text-destructive text-sm">{searchError}</div>
					{/if}

					{#if !selectedProject && searchResults.length > 0}
						<ul class="divide-y divide-border rounded-md border">
							{#each searchResults as r}
								<li>
									<button
										type="button"
										class="w-full text-left px-3 py-2 hover:bg-accent text-sm"
										onclick={() => selectProject(r)}
									>
										<span class="font-medium">{r.title}</span>
										<span class="block text-xs text-muted-foreground">{r.description}</span>
									</button>
								</li>
							{/each}
						</ul>
					{/if}

					{#if selectedProject}
						<Field.Field>
							<Field.FieldLabel>Selected Pack</Field.FieldLabel>
							<div class="flex items-center justify-between rounded-md border px-3 py-2">
								<span class="text-sm">{selectedProject.title}</span>
								<Button type="button" variant="ghost" size="sm" onclick={() => { selectedProject = null; versions = []; }}>
									Change
								</Button>
							</div>
							<input type="hidden" name="modpackProjectId" value={selectedProject.projectId} />
						</Field.Field>

						<Field.Field>
							<Field.FieldLabel for="modpackVersionId">Modpack Version</Field.FieldLabel>
							{#if versionsBusy}
								<p class="text-sm text-muted-foreground">Loading versions...</p>
							{:else if versions.length === 0}
								<p class="text-sm text-muted-foreground">
									No server-compatible versions found for this modpack.
								</p>
							{:else}
								<select
									id="modpackVersionId"
									name="modpackVersionId"
									required
									onchange={onVersionSelect}
									class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
								>
									<option value="">Select a version...</option>
									{#each versions as v}
										<option value={v.versionId}>
											{v.versionNumber} · {v.loader ?? 'auto'} · MC {v.gameVersions?.[0] ?? '?'}
										</option>
									{/each}
								</select>
							{/if}
							<!-- Shown for reference; the server re-derives these from the catalog. -->
							<input type="hidden" name="minecraftVersion" value={minecraftVersion} />
						</Field.Field>
					{/if}
				{/if}

				<Field.FieldGroup class="gap-4">
					<Field.Field>
						<Field.FieldLabel for="displayName">Display Name</Field.FieldLabel>
						<Input id="displayName" name="displayName" type="text" required placeholder="My Survival World" />
					</Field.Field>

					<Field.Field>
						<Field.FieldLabel for="slug">Folder Slug</Field.FieldLabel>
						<Input id="slug" name="slug" type="text" required placeholder="my-survival-world" />
						<Field.FieldDescription>Lowercase letters, numbers, and hyphens</Field.FieldDescription>
					</Field.Field>

				{#if !isModrinth && !isCurseForge && !isFtb}
					<Field.Field>
						<Field.FieldLabel for="minecraftVersion">Minecraft Version</Field.FieldLabel>
						<select
							id="minecraftVersion"
							name="minecraftVersion"
							required
							class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
						>
							{#each gameVersions as v}
								<option value={v}>{v === 'LATEST' ? 'Latest release' : v}</option>
							{/each}
						</select>
						{#if gameVersionsError}
							<Field.FieldDescription>{gameVersionsError} — using Latest release.</Field.FieldDescription>
						{/if}
					</Field.Field>
					{/if}
				</Field.FieldGroup>

				<Separator />

				<Field.FieldGroup class="gap-4">
					<Field.Field>
						<Field.FieldLabel for="memoryMb">Memory (MB)</Field.FieldLabel>
						<Field.FieldDescription>{defaultMemoryMb / 1024} GB default; adjust as needed.</Field.FieldDescription>
						<Input id="memoryMb" name="memoryMb" type="number" value={defaultMemoryMb} min="256" max="65536" />
					</Field.Field>

					<Field.Field>
						<Field.FieldLabel for="cpuLimit">CPU Cores</Field.FieldLabel>
						<Input id="cpuLimit" name="cpuLimit" type="number" value="2" min="1" max="64" />
					</Field.Field>

					<Field.Field>
						<Field.FieldLabel for="port">Port (0 = auto)</Field.FieldLabel>
						<Input id="port" name="port" type="number" value="0" min="0" max="65535" />
					</Field.Field>
				</Field.FieldGroup>

				<Separator />

				<Field.FieldGroup class="gap-4">
					<label class="flex items-center gap-2">
						<input type="checkbox" name="onlineMode" checked />
						<span class="text-sm">Online Mode</span>
					</label>

					<label class="flex items-center gap-2">
						<input type="checkbox" name="whitelistEnabled" />
						<span class="text-sm">Enable Whitelist</span>
					</label>
				</Field.FieldGroup>

				<div class="pt-4">
					<Button type="submit">Create Shard</Button>
				</div>
			</form>
		</Card.Content>
	</Card.Root>
</div>
