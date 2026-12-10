<script lang="ts">
	import { toast } from 'svelte-sonner';
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { LoaderCircle } from '@lucide/svelte';
	import { invalidateAll } from '$app/navigation';
	import { Button, buttonVariants } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as Field from '$lib/components/ui/field';
	import * as Select from '$lib/components/ui/select';
	import { Plus, Search } from '@lucide/svelte';

	type Result = { project: string; title: string; description: string; link: string };
	type Release = { id: string; label: string; filename: string; size: number; stable: boolean };
	const releaseLabel = (item: Release, latest: string) => `${item.label}${item.id === latest ? ' (latest release)' : ''}${item.stable ? '' : ' · pre-release'}`;
	let { shardId, extra }: { shardId: string; extra: { files: string[]; pack: { minecraft: string; loader: string } | null; error: string; awaitingCleanup: boolean; curseforge: boolean } } = $props();
	let endpoint = $derived(`/shards/${shardId}/settings/mods`);
	let open = $state(false);
	let mode = $state<'upload' | 'online' | 'remove'>('upload');
	let platform = $state('modrinth');
	let search = $state('');
	let searched = $state(false);
	let results = $state<Result[]>([]);
	let selected = $state<Result | null>(null);
	let releases = $state<Release[]>([]);
	let releaseId = $state('');
	let latestId = $state('');
	let release = $derived(releases.find((item) => item.id === releaseId));
	let remove = $state('');
	let file = $state<FileList>();
	let confirmed = $state(false);
	let busy = $state(false);
	let applying = $state(false);
	let error = $state('');
	let status = $state('');

	function resetSelection() {
		selected = null;
		releaseId = '';
		latestId = '';
		releases = [];
		confirmed = false;
	}

	function changeMode(next: typeof mode) {
		mode = next;
		resetSelection();
		error = '';
	}

	async function api(url: string, init?: RequestInit) {
		const response = await fetch(url, { ...init, redirect: 'manual', headers: { Accept: 'application/json' } });
		if (response.type === 'opaqueredirect' || response.status === 401) throw new Error('Your session expired. Sign in and try again.');
		if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('The mod request failed. Try again.');
		const body = await response.json();
		if (!response.ok) throw new Error(body.message ?? 'The mod request failed. Try again.');
		return body;
	}

	async function browse(project?: Result) {
		if (busy) return;
		resetSelection();
		selected = project ?? null;
		error = '';
		busy = true;
		try {
			const params = new URLSearchParams(project ? { platform, project: project.project } : { platform, q: search.trim() });
			const body = await api(`${endpoint}?${params}`);
			if (project) { releases = body.releases; latestId = body.latest; releaseId = body.latest; }
			else { results = body.results; searched = true; }
		} catch (cause) {
			error = cause instanceof Error ? cause.message : 'Could not load mods';
			if (!project) results = [];
		} finally { busy = false; }
	}

	async function apply(event: SubmitEvent) {
		event.preventDefault();
		if (busy || !confirmed) return;
		const data = new FormData(event.currentTarget as HTMLFormElement);
		data.set('mode', mode);
		if (mode === 'remove') data.set('filename', remove);
		if (mode === 'online' && selected) {
			data.set('platform', platform);
			data.set('project', selected.project);
			data.set('release', releaseId);
		}
		error = '';
		status = '';
		busy = true;
		applying = true;
		try {
			const body = await api(endpoint, { method: 'POST', body: data });
			open = false;
			status = `${body.filename} ${body.removed ? 'removed.' : 'added. Start the shard to apply the change.'}`;
			toast.success(status);
			await invalidateAll();
		} catch (cause) { error = cause instanceof Error ? cause.message : 'Could not change extra mods'; }
		finally { busy = false; applying = false; }
	}
</script>

<Dialog.Root bind:open>
	<div class="flex flex-wrap items-center justify-between gap-3">
		<div>
			<h3 class="text-sm font-medium">Extra mods</h3>
			<p class="text-sm text-muted-foreground">Stop the shard before making changes. Start it again to load newly added mods.</p>
		</div>
		<Dialog.Trigger class={buttonVariants({ size: 'sm' })} disabled={!extra.pack || busy} onclick={() => changeMode('upload')}>
			<Plus data-icon="inline-start" /> Add mod
		</Dialog.Trigger>
	</div>
	{#if extra.error}<p class="text-sm text-muted-foreground">{extra.error}</p>{/if}
	{#if extra.awaitingCleanup}<p class="text-sm text-muted-foreground">A runtime copy is missing its managed source. Repair ownership before starting or updating this pack.</p>{/if}
	{#if status}<p class="text-sm" role="status">{status}</p>{/if}
	{#if extra.files.length}
		<ul class="divide-y divide-border">
			{#each extra.files as filename (filename)}
				<li class="flex items-center justify-between gap-3 py-2">
					<span class="truncate font-mono text-sm" title={filename}>{filename}</span>
					<Button variant="outline" size="sm" disabled={busy} aria-label={`Remove ${filename}`} onclick={() => { changeMode('remove'); remove = filename; open = true; }}>Remove</Button>
				</li>
			{/each}
		</ul>
	{:else}
		<p class="text-sm text-muted-foreground">No extra mods installed.</p>
	{/if}

	<Dialog.Content class="max-h-[90vh] overflow-y-auto sm:max-w-lg" showCloseButton={!busy} onEscapeKeydown={(event) => busy && event.preventDefault()} onInteractOutside={(event) => busy && event.preventDefault()}>
		<Dialog.Header>
			<Dialog.Title>{mode === 'remove' ? 'Remove extra mod' : 'Add an extra mod'}</Dialog.Title>
			<Dialog.Description>
				{#if mode === 'remove'}Remove {remove} from the stopped shard. Back up your world first if it uses this mod.
				{:else if extra.pack}Minecraft {extra.pack.minecraft} · {extra.pack.loader}. Extra mods do not change the pinned modpack.{/if}
			</Dialog.Description>
		</Dialog.Header>
		{#if mode !== 'remove'}
			<div class="flex gap-2" role="group" aria-label="Mod source">
				<Button variant={mode === 'upload' ? 'secondary' : 'outline'} aria-pressed={mode === 'upload'} disabled={busy} onclick={() => changeMode('upload')}>Upload .jar</Button>
				<Button variant={mode === 'online' ? 'secondary' : 'outline'} aria-pressed={mode === 'online'} disabled={busy} onclick={() => changeMode('online')}>Search online</Button>
			</div>
		{/if}
		{#if mode === 'online'}
			<form class="flex flex-col gap-3" onsubmit={(event) => { event.preventDefault(); void browse(); }}>
				<Field.FieldGroup class="gap-3">
					<Field.Field>
						<Field.FieldLabel for="extra-mod-provider">Provider</Field.FieldLabel>
						<Select.Root type="single" bind:value={platform} disabled={busy} items={[{ value: 'modrinth', label: 'Modrinth' }, ...(extra.curseforge ? [{ value: 'curseforge', label: 'CurseForge' }] : [])]} onValueChange={() => { resetSelection(); results = []; searched = false; error = ''; }}>
							<Select.Trigger id="extra-mod-provider" class="w-full"><Select.Value /></Select.Trigger>
							<Select.Content><Select.Group>
								<Select.Item value="modrinth" label="Modrinth">Modrinth</Select.Item>
								{#if extra.curseforge}<Select.Item value="curseforge" label="CurseForge">CurseForge</Select.Item>{/if}
							</Select.Group></Select.Content>
						</Select.Root>
						{#if !extra.curseforge}<Field.FieldDescription>CurseForge requires an API key in system settings.</Field.FieldDescription>
						{:else if platform === 'curseforge'}<Field.FieldDescription>CurseForge does not confirm server support. Check the mod’s documentation before adding it.</Field.FieldDescription>{/if}
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="extra-mod-search">Search mods</Field.FieldLabel>
						<div class="flex gap-2">
							<Input id="extra-mod-search" type="search" bind:value={search} maxlength={100} disabled={busy} required />
							<Button type="submit" variant="outline" disabled={busy || !search.trim()}><Search data-icon="inline-start" /> Search</Button>
						</div>
					</Field.Field>
				</Field.FieldGroup>
			</form>
			{#if selected}
				<div class="flex items-center justify-between gap-2">
					<h3 class="text-sm font-medium"><a href={selected.link} target="_blank" rel="noopener noreferrer" class="underline underline-offset-2">{selected.title}</a></h3>
					<Button variant="ghost" size="sm" disabled={busy} onclick={resetSelection}>Back to results</Button>
				</div>
				{#if !busy && !releases.length && !error}<p class="text-sm text-muted-foreground">No compatible downloadable releases found.</p>{/if}
			{:else if results.length}
				<ul class="max-h-56 divide-y divide-border overflow-y-auto">
					{#each results as result}
						<li class="flex items-center justify-between gap-3 py-2">
							<div class="min-w-0"><p class="truncate text-sm font-medium"><a href={result.link} target="_blank" rel="noopener noreferrer" class="underline underline-offset-2">{result.title}</a></p><p class="line-clamp-2 text-xs text-muted-foreground">{result.description}</p></div>
							<Button size="sm" variant="outline" disabled={busy} aria-label={`Choose ${result.title}`} onclick={() => void browse(result)}>Choose</Button>
						</li>
					{/each}
				</ul>
			{:else if searched && !busy && !error}
				<p class="text-sm text-muted-foreground">No mods match this search.</p>
			{/if}
		{/if}
		{#if error}<p class="text-sm text-destructive" role="alert">{error}</p>{/if}
		{#if busy}<p class="inline-flex items-center gap-1.5 text-sm text-muted-foreground" role="status"><LoaderCircle class="size-3.5 animate-spin" aria-hidden="true" />Working…</p>{/if}
		{#if mode !== 'online' || releases.length}
			<form class="flex flex-col gap-4" onsubmit={apply}>
				<Field.FieldGroup class="gap-4">
					{#if mode === 'upload'}
						<Field.Field>
							<Field.FieldLabel for="extra-mod-file">Mod JAR</Field.FieldLabel>
							<Input id="extra-mod-file" name="jar" type="file" accept=".jar" bind:files={file} onchange={() => { confirmed = false; }} required disabled={busy} />
							<Field.FieldDescription>Up to 15 MiB. Mods run code on your server. Upload only trusted mods you know match your Minecraft version and loader.</Field.FieldDescription>
						</Field.Field>
					{:else if mode === 'online'}
						<Field.Field>
							<Field.FieldLabel for="extra-mod-release">Release</Field.FieldLabel>
							<Select.Root type="single" bind:value={releaseId} disabled={busy} items={releases.map((item) => ({ value: item.id, label: releaseLabel(item, latestId) }))} onValueChange={() => { confirmed = false; }}>
								<Select.Trigger id="extra-mod-release" class="w-full"><Select.Value placeholder="Choose a release…" /></Select.Trigger>
								<Select.Content><Select.Group>
									{#each releases as item (item.id)}<Select.Item value={item.id} label={releaseLabel(item, latestId)}>{releaseLabel(item, latestId)}</Select.Item>{/each}
								</Select.Group></Select.Content>
							</Select.Root>
							{#if release}<Field.FieldDescription>{release.filename} · {(release.size / 1024 / 1024).toFixed(2)} MiB</Field.FieldDescription>{/if}
						</Field.Field>
					{/if}
					{#if mode !== 'remove'}<p class="text-sm text-muted-foreground">Dependencies are not installed automatically. Back up the world and check the mod’s requirements first.</p>{/if}
					<label class="flex items-center gap-2 text-sm">
						<Checkbox name="confirm" bind:checked={confirmed} required disabled={busy} />
						{mode === 'remove' ? 'Confirm removal' : 'I trust this mod and want to add it'}
					</label>
				</Field.FieldGroup>
				<Dialog.Footer>
					<Button type="button" variant="outline" disabled={busy} onclick={() => { open = false; }}>Cancel</Button>
					<SubmitButton disabled={busy || !confirmed || (mode === 'online' && !release) || (mode === 'upload' && !file?.length)} pending={applying} pendingLabel={mode === 'remove' ? 'Removing…' : 'Adding…'} variant={mode === 'remove' ? 'destructive' : 'default'}>{mode === 'remove' ? 'Remove mod' : 'Add mod'}</SubmitButton>
				</Dialog.Footer>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
