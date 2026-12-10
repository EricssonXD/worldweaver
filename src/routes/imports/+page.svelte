<script lang="ts">
	import SubmitButton from '$lib/components/submit-button.svelte';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import * as Select from '$lib/components/ui/select';
	import { uploadImportArchive } from '$lib/client/import-upload';
	import { goto } from '$app/navigation';

	let { data } = $props();
	let removedSessionIds = $state<string[]>([]);
	let sessions = $derived(data.sessions.filter((session) => !removedSessionIds.includes(session.id)));
	let sourceName = $state('');
	const sourceItems = $derived(data.sources.map((source) => ({ value: source.name, label: `${source.name} · ${Math.ceil(source.size / 1024 / 1024)} MB` })));
	let sourceStopped = $state(false);
	let busy = $state(false);
	let errorMessage = $state<string | null>(null);
	let progress = $state(0);
	let fileInput: HTMLInputElement;
	// The last failed browser upload, so retrying the same file resumes its session and reservation.
	let pendingUpload: { key: string; id: string } | null = null;

	async function responseError(response: Response, fallback: string): Promise<Error> {
		try { return new Error(((await response.json()) as { message?: string }).message ?? fallback); } catch { return new Error(fallback); }
	}

	async function importHostArchive(): Promise<void> {
		busy = true; errorMessage = null;
		try {
			const response = await fetch('/imports', {
				method: 'POST', headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ sourceName, sourceStopped })
			});
			if (!response.ok) throw await responseError(response, 'Could not stage archive');
			const result = await response.json() as { session: { id: string } };
			await goto(`/imports/${result.session.id}`);
		} catch (error) { errorMessage = error instanceof Error ? error.message : 'Could not stage archive'; }
		finally { busy = false; }
	}

	async function removeSession(id: string): Promise<void> {
		try {
			const response = await fetch(`/imports/${encodeURIComponent(id)}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'delete' }) });
			if (!response.ok) throw await responseError(response, 'Could not remove import session');
			removedSessionIds = [...removedSessionIds, id];
		} catch (error) { errorMessage = error instanceof Error ? error.message : 'Could not remove import session'; }
	}

	async function importLocalArchive(event: Event): Promise<void> {
		const file = (event.currentTarget as HTMLInputElement).files?.[0];
		if (!file) return;
		busy = true; errorMessage = null; progress = 0;
		const key = `${file.name}:${file.size}:${file.lastModified}`;
		try {
			if (pendingUpload && pendingUpload.key !== key) {
				// A different file: give up the old session so its disk reservation does not block this one.
				await fetch(`/imports/${encodeURIComponent(pendingUpload.id)}/abort`, { method: 'POST' }).catch(() => undefined);
				pendingUpload = null;
			}
			const result = await uploadImportArchive(file, {
				sessionId: pendingUpload?.id,
				onSession: (id) => { pendingUpload = { key, id }; },
				onProgress: (offset, total) => { progress = Math.round(offset / total * 100); }
			});
			pendingUpload = null;
			await goto(`/imports/${result.id}`);
		} catch (error) { errorMessage = error instanceof Error ? error.message : 'Could not upload archive'; }
		finally { busy = false; if (fileInput) fileInput.value = ''; }
	}
</script>

<svelte:head><title>Import a world · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-3xl p-4 sm:p-6">
	<header class="mb-8">
		<p class="text-sm font-medium text-muted-foreground">Import</p>
		<h1 class="mt-2 text-3xl font-bold tracking-tight">Import an existing world</h1>
		<p class="mt-2 max-w-2xl text-muted-foreground">Start from a stopped and flushed Minecraft server. Worldweaver imports the archive into a custom-JAR shard without pinning a Minecraft version.</p>
	</header>

	{#if errorMessage}<p class="mb-4 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{errorMessage}</p>{/if}

	{#if sessions.length}
		<section class="mb-6 grid gap-3" aria-labelledby="sessions-heading">
			<div><h2 id="sessions-heading" class="text-lg font-semibold">Import sessions</h2><p class="text-sm text-muted-foreground">Open an active session to monitor it, cancel it, or start over.</p></div>
			{#each sessions as session, index (session.id)}
				<Card.Root size="sm" class="animate-enter" style="--i: {index}"><Card.Content class="flex flex-wrap items-center justify-between gap-3">
					<div class="min-w-0"><a class="font-medium hover:text-primary" href={`/imports/${session.id}`}>{session.sourceMode.replaceAll('_', ' ')}</a><p class="text-sm text-muted-foreground tabular-nums">{session.state.replaceAll('_', ' ')} · {session.receivedOffset}{session.expectedSize ? ` / ${session.expectedSize} bytes` : ''}</p></div>
					<div class="flex items-center gap-2"><Button variant="outline" size="sm" href={`/imports/${session.id}`}>Manage</Button>{#if ['succeeded', 'applied_unverified', 'failed', 'cancelled', 'expired'].includes(session.state)}<Button variant="ghost" size="sm" onclick={() => removeSession(session.id)}>Remove</Button>{/if}</div>
				</Card.Content></Card.Root>
			{/each}
		</section>
	{/if}

	<section aria-labelledby="source-heading" class="grid gap-4 md:grid-cols-2">
		<Card.Root>
			<Card.Header><Card.Title id="source-heading">On this host</Card.Title><Card.Description>Select a <code>.tar.zst</code>, <code>.tar</code>, or <code>.zip</code> from the service-owned imports folder.</Card.Description></Card.Header>
			<Card.Content class="grid gap-4">
				<div class="grid gap-2">
					<label class="text-sm font-medium" for="source">Archive</label>
					<Select.Root type="single" bind:value={sourceName} disabled={busy} items={sourceItems}>
						<Select.Trigger id="source" class="w-full"><Select.Value placeholder="Choose an archive" /></Select.Trigger>
						<Select.Content>
							{#each sourceItems as item (item.value)}<Select.Item value={item.value} label={item.label}>{item.label}</Select.Item>{:else}<Select.Empty>No eligible archives found.</Select.Empty>{/each}
						</Select.Content>
					</Select.Root>
				</div>
				<label class="flex items-start gap-2 text-sm" for="host-stopped"><Checkbox id="host-stopped" class="mt-0.5" bind:checked={sourceStopped} disabled={busy} /><span>I stopped the source server and ran <code>save-all flush</code>.</span></label>
				<SubmitButton type="button" disabled={busy || !sourceName || !sourceStopped} pending={busy && progress === 0} pendingLabel="Staging…" onclick={importHostArchive}>Inspect archive</SubmitButton>
				{#if data.sources.length === 0}<p class="text-sm text-muted-foreground">No eligible archives found.</p>{/if}
			</Card.Content>
		</Card.Root>

		<Card.Root>
			<Card.Header><Card.Title>From this computer</Card.Title><Card.Description>Upload a prebuilt archive in resumable chunks. No server folder or URL is accepted.</Card.Description></Card.Header>
			<Card.Content class="grid gap-4">
				<label class="grid gap-2 text-sm font-medium" for="archive">Archive file
					<input id="archive" bind:this={fileInput} type="file" accept=".tar.zst,.tar,.zip,application/zstd,application/x-tar,application/zip" onchange={importLocalArchive} disabled={busy} class="block w-full rounded-2xl border border-input p-2 text-sm font-normal file:mr-3 file:rounded-4xl file:border-0 file:bg-muted file:px-3 file:py-1 file:text-sm file:font-medium" />
				</label>
				{#if busy && progress > 0}<div class="flex flex-col gap-1.5"><div class="h-1.5 overflow-hidden rounded-full bg-muted"><div class="h-full origin-left bg-brand transition-transform duration-300 ease-out" style="transform: scaleX({progress / 100})"></div></div><p class="text-sm text-muted-foreground tabular-nums" role="status" aria-live="polite">Uploading… {progress}%</p></div>{/if}
				<p class="text-sm text-muted-foreground">The source must already be stopped and flushed. Regular files, including the server JAR, are imported as-is.</p>
			</Card.Content>
		</Card.Root>
	</section>
</div>
