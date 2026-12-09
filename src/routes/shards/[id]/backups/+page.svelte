<script lang="ts">
	import { enhance } from '$app/forms';
	import * as Card from '$lib/components/ui/card';
	import { Input } from '$lib/components/ui/input';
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
		<Card.Root class="mb-6">
			<Card.Content class="flex items-start gap-3 p-4" role="status">
				<LoaderCircle class="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
				<div>
				<p class="font-medium">{backupOp.kind === 'BACKUP' ? 'Backup' : 'Restore'} {backupOp.status}</p>
				<p class="text-sm text-muted-foreground">{backupOp.message || 'Working…'}</p>
				</div>
			</Card.Content>
		</Card.Root>
	{/if}

	<section aria-labelledby="backup-list-heading">
		<h2 id="backup-list-heading" class="mb-3 text-lg font-medium">Available backups</h2>
		{#if backups.length === 0}
			<Card.Root>
				<Card.Content class="p-6">
					<p class="text-sm font-medium">No backups yet</p>
					<p class="mt-1 text-sm text-muted-foreground">Create one before risky changes; restores overwrite the server's current data.</p>
				</Card.Content>
			</Card.Root>
		{:else}
			<div class="grid gap-3">
				{#each backups as backup, index (backup.backupId)}
					<Card.Root class="animate-enter" style="--i: {index}">
						<Card.Content class="p-4">
							<div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
								<div class="min-w-0">
									<p class="truncate font-medium">{backup.backupId}</p>
									<p class="text-sm text-muted-foreground tabular-nums">
										{new Date(backup.createdAt).toLocaleString()} · {(backup.archiveSizeBytes / 1024 / 1024).toFixed(1)} MB · {backup.consistencyMethod}
									</p>
								</div>
								<details class="w-full sm:w-auto">
									<summary class="w-fit cursor-pointer rounded-md text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground">Restore…</summary>
									<div class="mt-3 animate-enter rounded-xl border bg-muted/30 p-3 sm:min-w-96">
										<form method="post" action={`/shards/${shard.id}?/restore`} use:enhance={pending.enhance(`restore:${backup.backupId}`, submitAction, { success: 'Restore queued', error: false })} class="grid gap-3">
											<input type="hidden" name="backupId" value={backup.backupId} />
											<div>
												<label for="restore-{backup.backupId}" class="mb-1 block text-xs font-medium">
													Type <code class="font-bold text-destructive">{shard.slug}</code> to overwrite current data
												</label>
												<Input id="restore-{backup.backupId}" name="slug" placeholder={shard.slug} required />
											</div>
											<label class="flex items-center gap-2 text-xs">
												<input type="checkbox" name="confirm" value="on" required />
												I understand this is irreversible
											</label>
											<SubmitButton variant="destructive" size="sm" disabled={backupOp !== null} pending={pending.is(`restore:${backup.backupId}`)} pendingLabel="Queuing…">Restore</SubmitButton>
										</form>
									</div>
								</details>
							</div>
						</Card.Content>
					</Card.Root>
				{/each}
			</div>
		{/if}
	</section>
</div>
