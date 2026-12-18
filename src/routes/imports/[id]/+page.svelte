<script lang="ts">
	import { ArrowLeft, LoaderCircle } from '@lucide/svelte';
	import * as Card from '$lib/components/ui/card';
	import * as RadioGroup from '$lib/components/ui/radio-group';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import * as Field from '$lib/components/ui/field';
	import * as Select from '$lib/components/ui/select';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { JAVA_VERSION_OPTIONS } from '$lib/shared/constants';
	import { fetchMinecraftVersions, minecraftVersionLabel } from '$lib/shared/minecraft-options';

	let { data } = $props();
	let directDrivers = $derived(data.drivers ?? []);
	type Session = typeof data.session;
	type Target = {
		displayName: string;
		slug: string;
		driver: string;
		minecraftVersion: string;
		loaderVersion?: string;
		customServer: string;
		javaVersion: string;
		memoryMb: number | string;
		cpuLimit: number | string;
	};
	type ImportInventory = {
		entriesScanned?: number;
		totalBytes?: number;
		worldRoots?: string[];
		optionalPaths?: string[];
		includedPaths?: string[];
		warnings?: string[];
		suggestions?: Record<string, { value?: unknown }>;
		runtimeHints?: { runtimeAvailable?: boolean; conflicts?: Array<{ field?: string }>; driver?: { value?: string }; minecraftVersion?: { value?: string }; loaderVersion?: { value?: string } };
	};
	type RootCandidate = {
		id: string;
		rootPath?: string;
		worldsPath?: string;
		evidence?: string[];
		worldRoots?: string[];
	};

	let sessionOverride = $state<Session | null>(null);
	let session = $derived(sessionOverride ?? data.session);
	let errorMessage = $state<string | null>(null);
	let busy = $state(false);
	let reviewed = $state(false);
	let confirmInclude = $state(false);
	let target = $state<Target>({ displayName: '', slug: '', driver: 'minecraft.custom', minecraftVersion: '', customServer: '', javaVersion: 'auto', memoryMb: 4096, cpuLimit: 2 });
	let gameVersions = $state<string[]>(['LATEST']);
	let gameVersionsError = $state<string | null>(null);
	let selectedCandidateId = $state<string | null>(null);
	let selectionHeading = $state<HTMLElement | null>(null);
	let previousState: string | null = null;
	let refreshInFlight = false;
	let pageAlive = true;
	let initialized = false;
	let abortController: AbortController | null = null;

	function inventory(): ImportInventory { return (session.detectedInventory ?? {}) as ImportInventory; }
	function candidates(): RootCandidate[] {
		const detection = session.rootDetection as { candidates?: unknown[] } | null | undefined;
		if (!Array.isArray(detection?.candidates)) return [];
		return detection.candidates.filter((candidate): candidate is RootCandidate =>
			typeof candidate === 'object' && candidate !== null && typeof (candidate as RootCandidate).id === 'string'
		);
	}
	function suggestion(key: string): unknown { return inventory().suggestions?.[key]?.value; }
	function textValue(...values: unknown[]): string { return values.find((value): value is string => typeof value === 'string') ?? ''; }
	function scalarValue(...values: unknown[]): number | string { return values.find((value): value is number | string => typeof value === 'number' || typeof value === 'string') ?? 0; }
	function runtimeConflict(field: 'driver' | 'minecraftVersion'): boolean { return inventory().runtimeHints?.conflicts?.some((conflict) => conflict.field === field) ?? false; }
	function hasDriverSuggestion(): boolean { return typeof suggestion('driver') === 'string' && !runtimeConflict('driver'); }
	function hasVersionSuggestion(): boolean { return typeof suggestion('minecraftVersion') === 'string' && !runtimeConflict('minecraftVersion'); }
	function driverName(id: unknown): string { return directDrivers.find((driver) => driver.id === id)?.displayName ?? String(id ?? ''); }
	async function loadGameVersions(): Promise<void> {
		const result = await fetchMinecraftVersions(fetch, target.minecraftVersion);
		gameVersions = result.versions;
		gameVersionsError = result.error;
	}
	function slugify(value: unknown): string {
		return String(value ?? 'imported-world').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'imported-world';
	}
	function candidateLabel(candidate: RootCandidate): string {
		const root = candidate.rootPath || '.';
		return candidate.worldsPath && candidate.worldsPath !== root ? `${root} · ${candidate.worldsPath}` : root;
	}
	function evidenceLabel(candidate: RootCandidate): string {
		if (candidate.evidence?.includes('server.properties')) return 'server.properties marker';
		if (candidate.evidence?.includes('launcher')) return 'launcher marker';
		return 'world data markers';
	}
	function includePaths(): string[] {
		const imported = inventory().includedPaths;
		if (imported) return [...new Set(imported.map((path) => path.replace(/^data\//, '')).filter(Boolean))].sort();
		return [...new Set([...(inventory().worldRoots ?? []), ...(inventory().optionalPaths ?? []).map((path) => path.replace(/^data\//, ''))])].sort();
	}
	function jarPaths(): string[] {
		return [...new Set((inventory().includedPaths ?? [])
			.map((path) => path.replace(/^data\//, ''))
			.filter((path) => path.toLowerCase().endsWith('.jar') && !path.includes('/')))].sort();
	}
	function isTerminal(): boolean {
		return ['succeeded', 'applied_unverified', 'failed', 'cancelled', 'expired', 'manual_recovery_required'].includes(session.state);
	}
	function canCancel(): boolean {
		if (session.state === 'creating_target' && session.createOperationId) return false;
		return !['applying', 'rolling_back', 'apply_interrupted', 'rollback_interrupted', 'succeeded', 'applied_unverified', 'failed', 'cancelled', 'expired', 'manual_recovery_required'].includes(session.state);
	}
	function isPollable(): boolean {
		return ['queued', 'transferring', 'paused', 'verifying', 'ready_to_create', 'creating_target', 'target_create_failed', 'ready_to_attach', 'applying'].includes(session.state);
	}
	function canReturnToImports(): boolean {
		return ['transfer_interrupted', 'apply_interrupted', 'rollback_interrupted', 'manual_recovery_required', 'failed', 'cancelled', 'expired', 'succeeded', 'applied_unverified'].includes(session.state);
	}
	function canRemoveSession(): boolean {
		return ['failed', 'cancelled', 'expired', 'succeeded', 'applied_unverified'].includes(session.state);
	}
	function applySession(next: Session): void {
		if (!pageAlive) return;
		if (next.revision > session.revision || (next.revision === session.revision && next.updatedAt > session.updatedAt)) {
			if (next.state !== session.state || next.revision !== session.revision) {
				console.info('[import] status', { id: next.id, state: next.state, revision: next.revision, receivedBytes: next.receivedOffset, expectedBytes: next.expectedSize });
			}
			if (next.verificationError) console.warn('[import] verification-error', { id: next.id, state: next.state, code: next.verificationError.code });
			sessionOverride = next;
			if (next.reviewedTargetValues) target = { ...target, ...next.reviewedTargetValues };
		}
	}
	function verificationError(): { code?: string; message?: string } {
		return (session.verificationError ?? {}) as { code?: string; message?: string };
	}
	function stateMessage(): string {
		switch (session.state) {
			case 'queued': return 'Preparing the private staging area.';
			case 'transferring': return 'Receiving the archive.';
			case 'paused': return 'The transfer is paused.';
			case 'verifying': return 'Checking the archive and locating its world data.';
			case 'creating_target': return 'Creating the target shard before applying the import.';
			case 'ready_to_attach': return 'The target shard is ready for the import.';
			case 'applying': return 'Applying the selected archive data to the target shard.';
			case 'target_create_failed': return 'Target creation failed. Review the target values and try again.';
			case 'transfer_interrupted': return 'The transfer was interrupted. Return to imports to resume or choose another archive.';
			case 'apply_interrupted': return 'The import was interrupted while applying. Recovery is required before trying again.';
			case 'rollback_interrupted': return 'Rollback was interrupted. Do not retry until recovery is complete.';
			case 'manual_recovery_required': return 'Manual recovery is required before this shard can be used again.';
			case 'succeeded': return 'The import completed and the server is ready.';
			case 'applied_unverified': return session.readinessFailed
				? 'The import was applied, but the server readiness check failed. Imported files remain in /data; check the server logs.'
				: 'The import was applied while the server remains stopped.';
			case 'failed': return 'The import could not be completed.';
			case 'cancelled': return 'This import was cancelled.';
			case 'expired': return 'This import session expired.';
			default: return 'Import status updated.';
		}
	}

	$effect(() => {
		if (initialized) return;
		const persisted = session.reviewedTargetValues ?? {};
		const displayName = textValue(persisted.displayName, suggestion('displayName'), 'Imported Minecraft world');
		target = {
			displayName,
			slug: textValue(persisted.slug, slugify(displayName)),
			driver: textValue(persisted.driver, 'minecraft.custom', suggestion('driver')),
			minecraftVersion: textValue(persisted.minecraftVersion, suggestion('minecraftVersion')),
			loaderVersion: textValue(persisted.loaderVersion, suggestion('loaderVersion')) || undefined,
			customServer: textValue(persisted.customServer, suggestion('customServer')),
			javaVersion: textValue(persisted.javaVersion, suggestion('javaVersion'), 'auto'),
			memoryMb: scalarValue(persisted.memoryMb, suggestion('memoryMb'), 4096),
			cpuLimit: scalarValue(persisted.cpuLimit, suggestion('cpuLimit'), 2)
		};
		initialized = true;
	});

	$effect(() => {
		const ids = candidates().map((candidate) => candidate.id);
		if (selectedCandidateId && !ids.includes(selectedCandidateId)) selectedCandidateId = null;
		if (session.state === 'root_selection_required' && previousState !== 'root_selection_required') {
			queueMicrotask(() => { if (pageAlive) selectionHeading?.focus(); });
		}
		if (session.state !== 'creating_target') {
			reviewed = false;
			confirmInclude = false;
		}
		previousState = session.state;
	});

	async function refresh(): Promise<void> {
		if (refreshInFlight || !pageAlive) return;
		refreshInFlight = true;
		try {
			const response = await fetch(`/imports/${encodeURIComponent(session.id)}`, { signal: abortController?.signal });
			if (response.ok) applySession((await response.json() as { session: Session }).session);
		} finally { refreshInFlight = false; }
	}

	onMount(() => {
		pageAlive = true;
		abortController = new AbortController();
		void loadGameVersions();
		const timer = setInterval(async () => {
			if (!isPollable()) return;
			try { await refresh(); } catch { /* keep the current state during a transient refresh failure */ }
		}, 1500);
		return () => { pageAlive = false; clearInterval(timer); abortController?.abort(); abortController = null; };
	});

	async function post(body: Record<string, unknown>): Promise<void> {
		if (busy || !pageAlive) return;
		busy = true;
		errorMessage = null;
		try {
			const response = await fetch(`/imports/${encodeURIComponent(session.id)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: abortController?.signal });
			const result = await response.json() as { session?: Session; code?: string; message?: string };
			if (!response.ok || !result.session) {
				console.warn('[import] action-failed', { id: session.id, action: body.action ?? 'review', status: response.status, code: result.code ?? null });
				throw new Error(result.message ?? 'Import action failed');
			}
			applySession(result.session);
		} catch (error) {
			if (!pageAlive || (error instanceof DOMException && error.name === 'AbortError')) return;
			errorMessage = error instanceof Error ? error.message : 'Import action failed';
			try { await refresh(); } catch { /* preserve the actionable error */ }
		} finally { if (pageAlive) busy = false; }
	}
	async function selectRoot(): Promise<void> {
		if (!selectedCandidateId) {
			errorMessage = 'Choose one archive root before continuing.';
			return;
		}
		await post({ action: 'select_root', candidateId: selectedCandidateId, expectedRevision: session.revision, stagedDigest: session.expectedDigest });
	}
	async function review(): Promise<void> {
		await post({ action: 'review', reviewedTarget: target });
		if (pageAlive && !errorMessage) reviewed = true;
	}
	async function attach(): Promise<void> {
		await post({ action: 'attach', confirm: true, sourceStopped: true, includeConfirmed: confirmInclude, includePaths: includePaths(), startChoice: 'start' });
		if (pageAlive && !errorMessage) reviewed = true;
	}
	async function cancel(): Promise<void> {
		await post({ action: 'cancel' });
		if (pageAlive && !errorMessage) await goto('/imports');
	}
	async function chooseAnotherArchive(): Promise<void> {
		if (canCancel()) {
			await post({ action: 'cancel' });
		}
		if (pageAlive) await goto('/imports');
	}
	async function removeSession(): Promise<void> {
		if (busy || !pageAlive) return;
		busy = true;
		errorMessage = null;
		try {
			const response = await fetch(`/imports/${encodeURIComponent(session.id)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'delete' }), signal: abortController?.signal });
			if (!response.ok) throw new Error(((await response.json()) as { message?: string }).message ?? 'Could not remove import session');
			if (pageAlive) await goto('/imports');
		} catch (error) {
			if (pageAlive && !(error instanceof DOMException && error.name === 'AbortError')) errorMessage = error instanceof Error ? error.message : 'Could not remove import session';
		}
		finally { if (pageAlive) busy = false; }
	}
</script>

<svelte:head><title>Import review · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-3xl p-4 sm:p-6">
	<a href="/imports" class="mb-4 inline-flex items-center gap-1.5 rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground"><ArrowLeft class="size-3.5" aria-hidden="true" />Import</a>
	<header class="mb-6 flex items-start justify-between gap-4">
		<div><h1 class="text-2xl font-semibold">Review before creating</h1><p class="text-sm text-muted-foreground">Detected values are suggestions only. Nothing is created until the final confirmation.</p></div>
		<Button variant="outline" onclick={cancel} disabled={busy || !canCancel()}>Cancel</Button>
	</header>

	<p class="mb-4 rounded-xl border bg-muted/30 p-3 text-sm tabular-nums" role="status" aria-live="polite"><strong>{session.state.replaceAll('_', ' ')}</strong>{session.receivedOffset && session.expectedSize ? ` · ${session.receivedOffset} / ${session.expectedSize} bytes` : ''}</p>
	{#if errorMessage}<p class="mb-4 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{errorMessage}</p>{/if}

	{#if session.state === 'root_selection_required'}
		<Card.Root>
			<Card.Header><Card.Title id="root-selection-title"><h2 bind:this={selectionHeading} tabindex="-1">Choose the archive root</h2></Card.Title><Card.Description>More than one safe world folder was found. Choose the folder to import; no files are executed.</Card.Description></Card.Header>
			<Card.Content class="grid gap-5">
				<fieldset aria-labelledby="root-selection-title" aria-describedby="root-selection-help" class="grid gap-3">
					<legend class="sr-only">Available archive roots</legend>
					<p id="root-selection-help" class="text-sm text-muted-foreground">The choices are archive-relative paths. The selected archive root is imported into the shard, including regular runtime files and the custom JAR.</p>
					<RadioGroup.Root bind:value={() => selectedCandidateId ?? '', (value) => (selectedCandidateId = value || null)} disabled={busy} aria-labelledby="root-selection-title" class="grid gap-3">
					{#each candidates() as candidate (candidate.id)}
						<label class="flex cursor-pointer items-start gap-3 rounded-md border p-4 transition-colors hover:bg-muted/40 has-data-checked:border-primary has-data-checked:bg-muted/30">
							<RadioGroup.Item class="mt-1" value={candidate.id} aria-label={`Import ${candidateLabel(candidate)}`} />
							<span class="grid gap-1"><span class="font-medium">{candidateLabel(candidate)}</span><span class="text-sm text-muted-foreground">{evidenceLabel(candidate)}{candidate.worldRoots?.length ? ` · ${candidate.worldRoots.join(', ')}` : ''}</span></span>
						</label>
					{/each}
					</RadioGroup.Root>
					{#if candidates().length === 0}<p class="text-sm text-muted-foreground">No selectable archive roots remain. Choose another archive.</p>{/if}
				</fieldset>
				<div class="flex flex-wrap gap-2">
					<Button onclick={selectRoot} disabled={busy || !selectedCandidateId || candidates().length === 0}>Use this root</Button>
					<Button variant="outline" onclick={chooseAnotherArchive} disabled={busy}>Choose another archive</Button>
				</div>
			</Card.Content>
		</Card.Root>
	{:else if session.state === 'preflight_failed'}
		<Card.Root>
			<Card.Header><Card.Title>Archive could not be verified</Card.Title><Card.Description>The staged archive was not changed or applied.</Card.Description></Card.Header>
			<Card.Content class="grid gap-5">
				<p class="text-sm" role="alert">{verificationError().message ?? 'Import archive failed preflight.'}</p>
				{#if verificationError().code === 'IMPORT_ROOT_NOT_FOUND'}<p class="text-sm text-muted-foreground">No safe world root was found. Select a supported archive and try again.</p>{/if}
				<div class="flex flex-wrap gap-2"><Button onclick={chooseAnotherArchive} disabled={busy}>Choose another archive</Button>{#if canCancel()}<Button variant="outline" onclick={cancel} disabled={busy}>Cancel import</Button>{/if}</div>
			</Card.Content>
		</Card.Root>
	{:else if session.detectedInventory && ['ready_to_create', 'creating_target', 'target_create_failed', 'ready_to_attach', 'applying'].includes(session.state)}
		<section class="grid gap-4" aria-label="Import details">
			<Card.Root>
				<Card.Header><Card.Title>Source inventory</Card.Title><Card.Description>Every detected value remains unverified until you review it.</Card.Description></Card.Header>
				<Card.Content class="grid gap-3 text-sm">
					<dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
						<dt class="text-muted-foreground">Entries</dt><dd class="tabular-nums">{inventory().entriesScanned ?? '—'}</dd>
						<dt class="text-muted-foreground">Archive bytes</dt><dd class="tabular-nums">{inventory().totalBytes ?? '—'}</dd>
						<dt class="text-muted-foreground">World roots</dt><dd class="break-all">{(inventory().worldRoots ?? []).join(', ') || 'none detected'}</dd>
						<dt class="text-muted-foreground">Imported entries</dt><dd class="tabular-nums">{includePaths().length}</dd>
					</dl>
					{#if inventory().warnings?.length}<ul class="list-disc pl-5 text-warning">{#each inventory().warnings ?? [] as warning}<li>{warning}</li>{/each}</ul>{/if}
				</Card.Content>
			</Card.Root>

			<Card.Root>
				<Card.Header><Card.Title>Target shard</Card.Title><Card.Description>Worldweaver will create and start a direct Minecraft server from the resolved type and version.</Card.Description></Card.Header>
				<Card.Content class="grid gap-4">
					<div class="grid gap-4 sm:grid-cols-2">
						<Field.Field>
							<Field.FieldLabel for="displayName">Display name</Field.FieldLabel>
							<Input id="displayName" bind:value={target.displayName} disabled={session.state !== 'ready_to_create' && session.state !== 'target_create_failed'} />
						</Field.Field>
						<Field.Field>
							<Field.FieldLabel for="slug">Slug</Field.FieldLabel>
							<Input id="slug" bind:value={target.slug} disabled={session.state !== 'ready_to_create' && session.state !== 'target_create_failed'} />
						</Field.Field>
						<Field.Field>
							<Field.FieldLabel for="driver">Server type</Field.FieldLabel>
							<Select.Root type="single" items={directDrivers.map((driver) => ({ value: driver.id, label: driver.displayName }))} bind:value={target.driver} disabled={session.state !== 'ready_to_create' && session.state !== 'target_create_failed'}>
								<Select.Trigger id="driver" class="w-full" aria-label="Server type"><Select.Value placeholder="Choose a server type" /></Select.Trigger>
								<Select.Content>
									{#if directDrivers.length === 0}<Select.Empty>No server types are available.</Select.Empty>{:else}{#each directDrivers as driver}<Select.Item value={driver.id} label={driver.displayName}>{driver.displayName}</Select.Item>{/each}{/if}
								</Select.Content>
							</Select.Root>
							{#if hasDriverSuggestion()}<Field.FieldDescription>Detected from the archive; verify it before continuing.</Field.FieldDescription>{/if}
						</Field.Field>
						{#if target.driver !== 'minecraft.custom'}
						<Field.Field>
							<Field.FieldLabel for="minecraftVersion">Minecraft version</Field.FieldLabel>
							<Select.Root type="single" items={gameVersions.map((version) => ({ value: version, label: minecraftVersionLabel(version) }))} bind:value={target.minecraftVersion} disabled={session.state !== 'ready_to_create' && session.state !== 'target_create_failed'}>
								<Select.Trigger id="minecraftVersion" class="w-full" aria-label="Minecraft version"><Select.Value placeholder="Choose a Minecraft version" /></Select.Trigger>
								<Select.Content>
									{#if gameVersions.length === 0}<Select.Empty>No Minecraft versions are available.</Select.Empty>{:else}{#each gameVersions as version}<Select.Item value={version} label={minecraftVersionLabel(version)}>{minecraftVersionLabel(version)}</Select.Item>{/each}{/if}
								</Select.Content>
							</Select.Root>
							{#if hasVersionSuggestion()}<Field.FieldDescription>Detected from the archive; verify it before continuing.</Field.FieldDescription>{/if}
							{#if gameVersionsError}<Field.FieldDescription>{gameVersionsError} — using the current value.</Field.FieldDescription>{/if}
						</Field.Field>
						{:else}
						<Field.Field>
							<Field.FieldLabel for="customServer">Custom JAR file</Field.FieldLabel>
							<Select.Root type="single" items={jarPaths().map((path) => ({ value: path, label: path }))} bind:value={target.customServer} disabled={session.state !== 'ready_to_create' && session.state !== 'target_create_failed'}>
								<Select.Trigger id="customServer" class="w-full" aria-label="Custom JAR file"><Select.Value placeholder={jarPaths().length > 0 ? 'Choose a JAR file' : 'No JAR files found'} /></Select.Trigger>
								<Select.Content>
									{#if jarPaths().length === 0}<Select.Empty>No JAR files were found in the archive.</Select.Empty>{:else}{#each jarPaths() as path}<Select.Item value={path} label={path}>{path}</Select.Item>{/each}{/if}
								</Select.Content>
							</Select.Root>
							<Field.FieldDescription>Choose the JAR to run. Imported files stay in the shard; this runs with TYPE=CUSTOM and no VERSION pin.</Field.FieldDescription>
						</Field.Field>
						{/if}
						<Field.Field>
							<Field.FieldLabel for="javaVersion">Java version</Field.FieldLabel>
							<Select.Root type="single" items={JAVA_VERSION_OPTIONS.map((version) => ({ value: version, label: version === 'auto' ? 'Auto (recommended)' : `Java ${version}` }))} bind:value={target.javaVersion} disabled={session.state !== 'ready_to_create' && session.state !== 'target_create_failed'}>
								<Select.Trigger id="javaVersion" class="w-full" aria-label="Java version"><Select.Value /></Select.Trigger>
								<Select.Content>
									{#each JAVA_VERSION_OPTIONS as version}<Select.Item value={version} label={version === 'auto' ? 'Auto (recommended)' : `Java ${version}`}>{version === 'auto' ? 'Auto (recommended)' : `Java ${version}`}</Select.Item>{/each}
								</Select.Content>
							</Select.Root>
							<Field.FieldDescription>Auto selects the Java image; override it for unusual servers.</Field.FieldDescription>
						</Field.Field>
					</div>
					{#if session.state === 'ready_to_create' || session.state === 'target_create_failed'}<Button onclick={review} disabled={busy}>Review these values</Button>{/if}
				</Card.Content>
			</Card.Root>
		</section>

		{#if session.state === 'creating_target'}
			<Card.Root class="mt-4">
				<Card.Header><Card.Title>Final confirmation</Card.Title><Card.Description>This creates a new shard and applies only the exact include set above.</Card.Description></Card.Header>
				<Card.Content class="grid gap-4">
					<label class="flex items-start gap-2 text-sm" for="include-confirm"><Checkbox id="include-confirm" class="mt-0.5" bind:checked={confirmInclude} /><span>I reviewed the archive contents and understand the source must remain stopped. The new server will run the selected custom JAR.</span></label>
					<p class="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" role="alert">All regular files from this archive, including JARs, mods, scripts, and configs, will be imported. Only safe archive paths and file types are accepted.</p>
					<Button onclick={attach} disabled={busy || !confirmInclude}>Create, import, and start</Button>
				</Card.Content>
			</Card.Root>
		{/if}
	{:else if session.state === 'verifying'}
		<Card.Root><Card.Content class="grid justify-items-center gap-2 py-10 text-center"><LoaderCircle class="size-5 animate-spin text-muted-foreground" aria-hidden="true" /><p class="font-medium">Verifying archive…</p><p class="text-sm text-muted-foreground">{stateMessage()}</p></Card.Content></Card.Root>
	{:else if ['transfer_interrupted', 'apply_interrupted', 'rollback_interrupted', 'manual_recovery_required', 'failed', 'cancelled', 'expired', 'succeeded', 'applied_unverified'].includes(session.state)}
		<Card.Root><Card.Content class="grid gap-4 py-10 text-center"><p class="font-medium">{stateMessage()}</p><p class="text-sm text-muted-foreground">This page will not continue polling.</p>{#if canReturnToImports()}<div class="flex flex-wrap justify-center gap-2"><Button variant="outline" onclick={chooseAnotherArchive}>Return to imports</Button>{#if canRemoveSession()}<Button variant="ghost" onclick={removeSession} disabled={busy}>Remove session</Button>{/if}</div>{/if}</Card.Content></Card.Root>
	{:else}
		<Card.Root><Card.Content class="grid justify-items-center gap-2 py-10 text-center"><LoaderCircle class="size-5 animate-spin text-muted-foreground" aria-hidden="true" /><p class="font-medium">{stateMessage()}</p><p class="text-sm text-muted-foreground">This page will refresh while the import is in progress.</p></Card.Content></Card.Root>
	{/if}
</div>
