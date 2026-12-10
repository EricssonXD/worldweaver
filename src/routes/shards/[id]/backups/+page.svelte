<script lang="ts">
	import { enhance } from '$app/forms';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import TypedConfirmDialog from '$lib/components/typed-confirm-dialog.svelte';
	import ShardNavigation from '$lib/components/shard-navigation.svelte';
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { FormPending } from '$lib/client/form-pending.svelte';
	import { LoaderCircle } from '@lucide/svelte';

	let { data } = $props();
	let shard = $derived(data.shard);
	let backups = $derived(data.backups);
	let backupOp = $derived(data.backupOp);
	let errorMessage = $state<string | null>(null);
	const pending = new FormPending();
	let restoreOpen = $state(false);
	let restoreId = $state('');

	// Close the dialog on success; failures keep it open and toast (the inline error sits behind the modal).
	const restoreAction = () => async (input: { result: { type: string; data?: unknown }; update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void> }) => {
		if (input.result.type === 'success') restoreOpen = false;
		await submitAction()(input);
	};

	const submitAction = () => {
		return async ({ result, update }: { result: { type: string; data?: unknown }; update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void> }) => {
			errorMessage = null;
			if (result.type === 'failure') {
				errorMessage = (result.data as { message?: string })?.message ?? 'Backup action failed';
			}
			await update({ reset: false, invalidateAll: true });
		};
	};
</script>

<svelte:head><title>Backups · {shard.displayName} · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-6xl p-4 sm:p-6">
	<ShardNavigation />

	<div class="mb-6 flex flex-wrap items-start justify-between gap-3">
		<div>
			<h1 class="text-2xl font-semibold">Backups</h1>
			<p class="text-sm text-muted-foreground">Verifiable local archives for {shard.displayName}</p>
		</div>
		<form method="post" action={`/shards/${shard.id}?/backup`} use:enhance={pending.enhance('backup', submitAction, { success: 'Backup queued', error: false })}>
			<SubmitButton variant="outline" disabled={backupOp !== null} pending={pending.is('backup')} pendingLabel="Queuing…">Create backup</SubmitButton>
		</form>
	</div>

	{#if errorMessage}
		<p class="mb-4 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{errorMessage}</p>
	{/if}

	{#if backupOp}
		<p class="mb-4 flex items-center gap-2 rounded-xl border bg-muted/30 px-3 py-2 text-sm" role="status">
			<LoaderCircle class="size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
			<span class="font-medium">{backupOp.kind === 'BACKUP' ? 'Backup' : 'Restore'} {backupOp.status}</span>
			<span class="text-muted-foreground">{backupOp.message || 'Working…'}</span>
		</p>
	{/if}

	<section aria-labelledby="backup-list-heading">
		<h2 id="backup-list-heading" class="mb-2 text-sm font-medium text-muted-foreground">Available backups</h2>
		<Card.Root class="py-1">
			<Card.Content>
				{#if backups.length === 0}
					<div class="py-6">
						<p class="text-sm font-medium">No backups yet</p>
						<p class="mt-1 text-sm text-muted-foreground">Create one before risky changes; restores overwrite the server's current data.</p>
					</div>
				{:else}
					<ul class="divide-y">
						{#each backups as backup, index (backup.backupId)}
							<li class="flex animate-enter items-center justify-between gap-4 py-3" style="--i: {index}">
								<div class="min-w-0">
									<p class="truncate text-sm font-medium" title={backup.backupId}>{backup.backupId}</p>
									<p class="text-sm text-muted-foreground tabular-nums">
										{new Date(backup.createdAt).toLocaleString()} · {(backup.archiveSizeBytes / 1024 / 1024).toFixed(1)} MB · {backup.consistencyMethod}
									</p>
								</div>
								<Button variant="outline" size="sm" disabled={backupOp !== null} onclick={() => { restoreId = backup.backupId; restoreOpen = true; }}>Restore…</Button>
							</li>
						{/each}
					</ul>
				{/if}
			</Card.Content>
		</Card.Root>
	</section>
</div>

<TypedConfirmDialog
	bind:open={restoreOpen}
	title="Restore this backup?"
	description={`Overwrites the current data of ${shard.displayName} with ${restoreId}. This cannot be undone.`}
	action={`/shards/${shard.id}?/restore`}
	expected={shard.slug}
	inputName="slug"
	acknowledge="I understand this is irreversible"
	submit={pending.enhance('restore', restoreAction, { success: 'Restore queued' })}
	pending={pending.is('restore')}
	disabled={backupOp !== null}
	confirmLabel="Restore"
	pendingLabel="Queuing…"
>
	{#snippet fields()}<input type="hidden" name="backupId" value={restoreId} />{/snippet}
</TypedConfirmDialog>
