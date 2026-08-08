<script lang="ts">
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';

	let { data } = $props();
	type Session = typeof data.session;
	type ImportInventory = {
		entriesScanned?: number;
		totalBytes?: number;
		worldRoots?: string[];
		optionalPaths?: string[];
		warnings?: string[];
		suggestions?: Record<string, { value?: unknown }>;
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
	let startChoice = $state<'start' | 'stopped'>('stopped');
	let target = $state<Record<string, unknown>>({});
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
		return [...new Set([...(inventory().worldRoots ?? []), ...(inventory().optionalPaths ?? []).map((path) => path.replace(/^data\//, ''))])].sort();
	}
	function isTerminal(): boolean {
		return ['succeeded', 'applied_unverified', 'failed', 'cancelled', 'expired', 'manual_recovery_required'].includes(session.state);
	}
	function canCancel(): boolean {
		return !['creating_target', 'applying', 'rolling_back', 'apply_interrupted', 'rollback_interrupted', 'succeeded', 'applied_unverified', 'failed', 'cancelled', 'expired', 'manual_recovery_required'].includes(session.state);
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
			case 'applied_unverified': return 'The import was applied while the server remains stopped.';
			case 'failed': return 'The import could not be completed.';
			case 'cancelled': return 'This import was cancelled.';
			case 'expired': return 'This import session expired.';
			default: return 'Import status updated.';
		}
	}

	$effect(() => {
		if (initialized) return;
		const persisted = session.reviewedTargetValues ?? {};
		target = {
			displayName: persisted.displayName ?? suggestion('displayName') ?? 'Imported Fabric world',
			slug: persisted.slug ?? slugify(persisted.displayName ?? suggestion('displayName')),
			driver: persisted.driver ?? 'minecraft.modrinth',
			minecraftVersion: persisted.minecraftVersion ?? suggestion('minecraftVersion') ?? '',
			modpackProjectId: persisted.modpackProjectId ?? suggestion('modpackProjectId') ?? '',
			modpackVersionId: persisted.modpackVersionId ?? suggestion('modpackVersionId') ?? '',
			javaVersion: persisted.javaVersion ?? suggestion('javaVersion') ?? 'auto',
			memoryMb: persisted.memoryMb ?? suggestion('memoryMb') ?? 4096,
			cpuLimit: persisted.cpuLimit ?? suggestion('cpuLimit') ?? 2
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
		await post({ action: 'attach', confirm: true, sourceStopped: true, includeConfirmed: confirmInclude, includePaths: includePaths(), startChoice });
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

<main class="mx-auto max-w-4xl p-6">
	<header class="mb-6 flex items-start justify-between gap-4">
		<div><p class="text-sm font-medium text-muted-foreground">Worldweaver / import review</p><h1 class="mt-2 text-3xl font-bold tracking-tight">Review before creating</h1><p class="mt-2 text-muted-foreground">Detected values are suggestions only. Nothing is created until the final confirmation.</p></div>
		<Button variant="outline" onclick={cancel} disabled={busy || !canCancel()}>Cancel</Button>
	</header>

	<p class="mb-4 rounded-md border bg-muted/30 p-3 text-sm" role="status" aria-live="polite"><strong>{session.state.replaceAll('_', ' ')}</strong>{session.receivedOffset && session.expectedSize ? ` · ${session.receivedOffset} / ${session.expectedSize} bytes` : ''}</p>
	{#if errorMessage}<p class="mb-4 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{errorMessage}</p>{/if}

	{#if session.state === 'root_selection_required'}
		<Card.Root>
			<Card.Header><Card.Title id="root-selection-title"><h2 bind:this={selectionHeading} tabindex="-1">Choose the archive root</h2></Card.Title><Card.Description>More than one safe world folder was found. Choose the folder to import; no files are executed.</Card.Description></Card.Header>
			<Card.Content class="grid gap-5">
				<fieldset aria-labelledby="root-selection-title" aria-describedby="root-selection-help" class="grid gap-3">
					<legend class="sr-only">Available archive roots</legend>
					<p id="root-selection-help" class="text-sm text-muted-foreground">The choices are archive-relative paths. Runtime files, scripts, secrets, mods, logs, and JARs stay excluded.</p>
					{#each candidates() as candidate (candidate.id)}
						<label class="flex cursor-pointer items-start gap-3 rounded-md border p-4 transition-colors hover:bg-muted/40 has-[:checked]:border-primary has-[:checked]:bg-muted/30">
							<input class="mt-1" type="radio" name="import-root" value={candidate.id} bind:group={selectedCandidateId} aria-label={`Import ${candidateLabel(candidate)}`} disabled={busy} />
							<span class="grid gap-1"><span class="font-medium">{candidateLabel(candidate)}</span><span class="text-sm text-muted-foreground">{evidenceLabel(candidate)}{candidate.worldRoots?.length ? ` · ${candidate.worldRoots.join(', ')}` : ''}</span></span>
						</label>
					{/each}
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
		<section class="grid gap-4 lg:grid-cols-[1fr_1.2fr]" aria-label="Import details">
			<Card.Root>
				<Card.Header><Card.Title>Source inventory</Card.Title><Card.Description>Every detected value remains unverified until you review it.</Card.Description></Card.Header>
				<Card.Content class="grid gap-3 text-sm">
					<p><span class="font-medium">Entries:</span> {inventory().entriesScanned ?? '—'}</p>
					<p><span class="font-medium">Archive bytes:</span> {inventory().totalBytes ?? '—'}</p>
					<p><span class="font-medium">World roots:</span> {(inventory().worldRoots ?? []).join(', ') || 'none detected'}</p>
					<p><span class="font-medium">Include set:</span> {includePaths().join(', ') || 'none'}</p>
					{#if inventory().warnings?.length}<ul class="list-disc pl-5 text-amber-700">{#each inventory().warnings ?? [] as warning}<li>{warning}</li>{/each}</ul>{/if}
				</Card.Content>
			</Card.Root>

			<Card.Root>
				<Card.Header><Card.Title>Target shard</Card.Title><Card.Description>Choose an exact compatible Modrinth Fabric runtime. Direct Fabric runtime synthesis is not supported.</Card.Description></Card.Header>
				<Card.Content class="grid gap-4">
					<div class="grid gap-4 sm:grid-cols-2">
						<label class="grid gap-1 text-sm font-medium" for="displayName">Display name<input id="displayName" bind:value={target.displayName} disabled={session.state !== 'ready_to_create' && session.state !== 'target_create_failed'} class="h-10 rounded-md border bg-background px-3" /></label>
						<label class="grid gap-1 text-sm font-medium" for="slug">Slug<input id="slug" bind:value={target.slug} disabled={session.state !== 'ready_to_create' && session.state !== 'target_create_failed'} class="h-10 rounded-md border bg-background px-3" /></label>
						<label class="grid gap-1 text-sm font-medium" for="minecraftVersion">Minecraft version<input id="minecraftVersion" bind:value={target.minecraftVersion} disabled={session.state !== 'ready_to_create' && session.state !== 'target_create_failed'} class="h-10 rounded-md border bg-background px-3" /></label>
						<label class="grid gap-1 text-sm font-medium" for="modpackProjectId">Modrinth project ID<input id="modpackProjectId" bind:value={target.modpackProjectId} disabled={session.state !== 'ready_to_create' && session.state !== 'target_create_failed'} class="h-10 rounded-md border bg-background px-3" /></label>
						<label class="grid gap-1 text-sm font-medium" for="modpackVersionId">Modrinth version ID<input id="modpackVersionId" bind:value={target.modpackVersionId} disabled={session.state !== 'ready_to_create' && session.state !== 'target_create_failed'} class="h-10 rounded-md border bg-background px-3" /></label>
						<label class="grid gap-1 text-sm font-medium" for="javaVersion">Java<input id="javaVersion" bind:value={target.javaVersion} disabled={session.state !== 'ready_to_create' && session.state !== 'target_create_failed'} class="h-10 rounded-md border bg-background px-3" /></label>
					</div>
					{#if session.state === 'ready_to_create' || session.state === 'target_create_failed'}<Button onclick={review} disabled={busy}>Review these values</Button>{/if}
				</Card.Content>
			</Card.Root>
		</section>

		{#if session.state === 'creating_target'}
			<Card.Root class="mt-4">
				<Card.Header><Card.Title>Final confirmation</Card.Title><Card.Description>This creates a new shard and applies only the exact include set above.</Card.Description></Card.Header>
				<Card.Content class="grid gap-4">
					<label class="flex items-start gap-2 text-sm" for="include-confirm"><input id="include-confirm" type="checkbox" bind:checked={confirmInclude} /><span>I reviewed the include list and understand the source must remain stopped.</span></label>
					<label class="grid gap-1 text-sm font-medium" for="start-choice">After applying<select id="start-choice" bind:value={startChoice} class="h-10 rounded-md border bg-background px-3"><option value="stopped">Leave stopped</option><option value="start">Start and check readiness</option></select></label>
					<Button onclick={attach} disabled={busy || !confirmInclude}>Create shard and import</Button>
				</Card.Content>
			</Card.Root>
		{/if}
	{:else if session.state === 'verifying'}
		<Card.Root><Card.Content class="grid gap-2 py-10 text-center"><p class="font-medium">Verifying archive</p><p class="text-sm text-muted-foreground">{stateMessage()}</p></Card.Content></Card.Root>
	{:else if ['transfer_interrupted', 'apply_interrupted', 'rollback_interrupted', 'manual_recovery_required', 'failed', 'cancelled', 'expired', 'succeeded', 'applied_unverified'].includes(session.state)}
		<Card.Root><Card.Content class="grid gap-4 py-10 text-center"><p class="font-medium">{stateMessage()}</p><p class="text-sm text-muted-foreground">This page will not continue polling.</p>{#if canReturnToImports()}<div class="flex flex-wrap justify-center gap-2"><Button variant="outline" onclick={chooseAnotherArchive}>Return to imports</Button>{#if canRemoveSession()}<Button variant="ghost" onclick={removeSession} disabled={busy}>Remove session</Button>{/if}</div>{/if}</Card.Content></Card.Root>
	{:else}
		<Card.Root><Card.Content class="grid gap-2 py-10 text-center"><p class="font-medium">{stateMessage()}</p><p class="text-sm text-muted-foreground">This page will refresh while the import is in progress.</p></Card.Content></Card.Root>
	{/if}
</main>
