<script lang="ts">
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { FormPending } from '$lib/client/form-pending.svelte';
	import { enhance } from '$app/forms';
	import * as Card from '$lib/components/ui/card';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Switch } from '$lib/components/ui/switch';
	import { Textarea } from '$lib/components/ui/textarea';
	import SettingsRow from '$lib/components/settings-row.svelte';
	import ThemePicker from '$lib/components/theme-picker.svelte';
	import { TriangleAlert } from '@lucide/svelte';
	import { toast } from 'svelte-sonner';
	import { tick, untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import { confirmDialog } from '$lib/client/confirm.svelte';

	let { data, form } = $props();
	let configured = $state(untrack(() => data.curseforgeApiKey.configured));
	let preview = $state(untrack(() => data.curseforgeApiKey.preview));
	let updateState = $state<string>(untrack(() => data.updateStatus.state));
	let httpsSettings = $state(untrack(() => data.httpsSettings));
	let httpsApplyState = $state<string>(untrack(() => data.httpsSettingsApply.state));
	let message = $state('');
	let errorAlert = $state('');
	let updateMessage = $state('');
	let timeZoneInput = $state(untrack(() => data.timeZone.override ?? ''));
	let timeZoneForm = $state<HTMLFormElement>();
	let timeZoneDialogOpen = $state(false);
	let timeZoneApplyMode = $state<'defer' | 'restart'>('defer');
	let bypassTimeZoneDialog = $state(false);
	let release = $state<{ latest: string | null; available: boolean; error: boolean } | null>(null);

	function isValidClientTimeZone(value: string): boolean {
		if (!/^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)*$/.test(value)) return false;
		try {
			new Intl.DateTimeFormat(undefined, { timeZone: value });
			return true;
		} catch {
			return false;
		}
	}

	let trimmedTimeZoneInput = $derived(timeZoneInput.trim());
	let targetTimeZone = $derived(trimmedTimeZoneInput || data.timeZone.detected || data.timeZone.effective);
	let inputTimeZoneValid = $derived(!trimmedTimeZoneInput || isValidClientTimeZone(trimmedTimeZoneInput));
	let affectedRunningShards = $derived(
		inputTimeZoneValid ? data.timeZone.runningShards.filter((s) => s.timeZone !== targetTimeZone) : []
	);
	let restartableShards = $derived(affectedRunningShards.filter((s) => !s.busy));
	let pendingRestartShards = $derived(
		data.timeZone.runningShards.filter((s) => s.timeZone !== data.timeZone.effective)
	);
	let timeZoneDescription = $derived.by(() => {
		const base = `Used by Minecraft servers for in-game time and logs. Currently ${data.timeZone.effective}${data.timeZone.override ? ' (manual)' : ' (auto-detected from your browser)'}. Leave blank for auto.`;
		if (!inputTimeZoneValid) return base;
		if (affectedRunningShards.length > 0) {
			const names = affectedRunningShards.map((s) => s.name).join(', ');
			return `${base} Affects running ${affectedRunningShards.length === 1 ? 'server' : 'servers'}: ${names}. Saving lets you apply on next start or restart now.`;
		}
		if (data.timeZone.runningShards.length > 0) return `${base} All running servers already use ${targetTimeZone}.`;
		return `${base} No servers are currently running.`;
	});
	$effect(() => {
		void data.version;
		if (release || updateState === 'updating' || updateState === 'restarting') return;
		fetch('/settings/update-check').then((response) => response.ok ? response.json() : Promise.reject()).then((value) => { release = value; }).catch(() => { release = { latest: null, available: false, error: true }; });
	});
	$effect(() => {
		if (updateState !== 'updating' && updateState !== 'restarting') return;
		let stopped = false;
		let timer: ReturnType<typeof setTimeout>;
		const controller = new AbortController();
		async function poll() {
			if (!document.hidden) {
				try {
					const response = await fetch('/settings/update-status', { signal: controller.signal, headers: { accept: 'application/json' } });
					if (response.ok) {
						const status = await response.json();
						if (stopped) return;
						updateMessage = status.message;
						if (status.state === 'complete' || status.state === 'failed') {
							await invalidateAll().catch(() => {});
							if (!stopped) updateState = status.state;
							return;
						}
						if (status.state === 'restarting') updateState = status.state;
					}
				} catch { /* Retry after a temporary disconnect. */ }
			}
			if (!stopped) timer = setTimeout(poll, 3000);
		}
		timer = setTimeout(poll, 3000);
		return () => { stopped = true; clearTimeout(timer); controller.abort(); };
	});
	$effect(() => {
		updateState = data.updateStatus.state;
		if (updateState === 'complete' || updateState === 'failed') updateMessage = data.updateStatus.message;
	});
	let httpsMessage = $state('');
	// Report the browser's zone once per change so "auto" follows the user, not the app container.
	$effect(() => {
		const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
		if (browser === data.timeZone.detected) return;
		const body = new FormData();
		body.set('timeZone', browser);
		fetch('?/detectTimeZone', { method: 'POST', body, headers: { 'x-sveltekit-action': 'true' } }).then(() => invalidateAll()).catch(() => {});
	});
	const pending = new FormPending();

	const submit = () => {
		message = '';
		return async ({ result, update }: { result: { type: string; data?: unknown }; update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void> }) => {
			if (result.type === 'failure') {
				message = (result.data as { message?: string })?.message ?? 'Could not save settings';
			} else if (result.type === 'success') {
				const saved = result.data as { configured?: boolean; preview?: string };
				configured = saved.configured === true;
				preview = saved.preview ?? '';
				message = configured ? 'CurseForge API key saved.' : 'CurseForge API key cleared.';
			}
			await update({ reset: true, invalidateAll: true });
		};
	};

	async function confirmTimeZoneApply(mode: 'defer' | 'restart') {
		timeZoneApplyMode = mode;
		bypassTimeZoneDialog = true;
		timeZoneDialogOpen = false;
		await tick();
		timeZoneForm?.requestSubmit();
	}

	async function openPendingRestartDialog() {
		timeZoneInput = data.timeZone.override ?? '';
		await tick();
		timeZoneDialogOpen = true;
	}

	const submitTimeZone = ({ cancel }: { cancel: () => void }) => {
		if (!bypassTimeZoneDialog && inputTimeZoneValid && affectedRunningShards.length > 0) {
			cancel();
			timeZoneDialogOpen = true;
			return;
		}
		bypassTimeZoneDialog = false;
		message = '';
		errorAlert = '';
		return async ({ result, update }: { result: { type: string; data?: unknown }; update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void> }) => {
			try {
				if (result.type === 'failure') {
					const err = (result.data as { message?: string })?.message ?? 'Could not save timezone';
					errorAlert = err;
					toast.error(err);
				} else if (result.type === 'success') {
					timeZoneInput = timeZoneInput.trim();
					const payload = result.data as {
						effectiveTimeZone?: string;
						timeZoneApplied?: { restarted: string[]; deferred: string[]; skipped: string[]; failed: { name: string; message: string }[] };
					};
					const applied = payload.timeZoneApplied;
					const effective = payload.effectiveTimeZone ?? targetTimeZone;
					const parts = [
						`Timezone saved (${effective}).`,
						applied?.restarted.length ? `Restarted: ${applied.restarted.join(', ')}.` : '',
						applied?.deferred.length ? `Will apply on next restart: ${applied.deferred.join(', ')}.` : '',
						applied?.skipped.length ? `Busy, will update on next start: ${applied.skipped.join(', ')}.` : '',
						applied?.failed.length ? `Failed: ${applied.failed.map((f) => `${f.name} (${f.message})`).join('; ')}.` : ''
					].filter(Boolean);
					const summary = parts.join(' ');
					if (applied?.failed.length) {
						errorAlert = summary;
						toast.error(summary);
					} else if (applied?.skipped.length) {
						message = summary;
						toast.warning(summary);
					} else {
						message = summary;
						toast.success(summary);
					}
				}
				await update({ reset: false, invalidateAll: true });
			} finally {
				timeZoneApplyMode = 'defer';
			}
		};
	};

	const submitHttps = () => {
		httpsMessage = '';
		return async ({ result, update }: { result: { type: string; data?: unknown }; update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void> }) => {
			if (result.type === 'failure') {
				httpsMessage = (result.data as { message?: string })?.message ?? 'Could not apply HTTPS settings';
			} else if (result.type === 'success') {
				const saved = result.data as { httpsSettings?: typeof httpsSettings; httpsSettingsApply?: { state?: string } };
				if (saved.httpsSettings) httpsSettings = saved.httpsSettings;
				httpsApplyState = saved.httpsSettingsApply?.state ?? 'applying';
				httpsMessage = 'HTTPS settings are being applied. The page may reconnect after the service restarts.';
			}
			await update({ reset: false, invalidateAll: true });
		};
	};

	const submitUpdate = async ({ cancel }: { cancel: () => void }) => {
		if (!(await confirmDialog({ title: 'Update Worldweaver?', description: 'Worldweaver will download the configured image and restart. The web interface will temporarily disconnect.', confirmLabel: 'Update and restart' }))) {
			cancel();
			return;
		}
		updateMessage = '';
		return async ({ result, update }: { result: { type: string; data?: unknown }; update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void> }) => {
			if (result.type === 'failure') {
				updateMessage = (result.data as { message?: string })?.message ?? 'Could not start the update';
			} else if (result.type === 'success') {
				const status = (result.data as { updateStatus?: { state?: string; message?: string } })?.updateStatus;
				updateState = status?.state ?? 'updating';
				updateMessage = status?.message ?? 'Update started. Worldweaver will restart shortly.';
			}
			await update({ reset: false, invalidateAll: true });
		};
	};
</script>

<svelte:head><title>Settings · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-3xl p-4 sm:p-6">
	<div class="mb-6">
		<h1 class="text-2xl font-semibold">Settings</h1>
		<p class="text-sm text-muted-foreground">Integrations and deployment options shared by all shards.</p>
	</div>

	{#if pending.is('timezone') && timeZoneApplyMode === 'restart' && restartableShards.length > 0}
		<p class="mb-4 rounded-md border border-warning/30 bg-warning/10 p-3 text-sm text-warning" role="status" aria-live="polite">
			Applying timezone {targetTimeZone} and restarting {restartableShards.map((s) => s.name).join(', ')}… This may take a moment.
		</p>
	{/if}
	{#if message}<p class="mb-4 rounded-md border bg-muted/30 p-3 text-sm" role="status" aria-live="polite">{message}</p>{/if}
	{#if errorAlert || form?.message}<p class="mb-4 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{errorAlert || form?.message}</p>{/if}
	{#if updateMessage || updateState === 'complete' || updateState === 'failed'}
		<p class="mb-4 rounded-md border bg-muted/30 p-3 text-sm" role="status" aria-live="polite">{updateMessage || data.updateStatus.message}</p>
	{/if}

	<section aria-labelledby="appearance-heading" class="mb-6">
		<h2 id="appearance-heading" class="mb-2 text-sm font-medium text-muted-foreground">Appearance</h2>
		<Card.Root>
			<Card.Content>
				<ThemePicker />
			</Card.Content>
		</Card.Root>
	</section>

	<section aria-labelledby="about-heading" class="mb-6">
		<h2 id="about-heading" class="mb-2 text-sm font-medium text-muted-foreground">About</h2>
		<Card.Root class="py-1"><Card.Content class="divide-y">
			<SettingsRow label="Running version" description="The version currently running.">{data.version === 'unknown' ? 'Unknown' : data.version}</SettingsRow>
			<SettingsRow label="Worldweaver updates" description={release?.available ? `Official release ${release.latest} is available. Updates pull your configured image; pinned or custom images may not receive it.` : release?.error ? 'Could not check for updates for this build.' : release ? 'No newer published image is available.' : 'Checking for updates…'}>
				<form method="post" action="?/update" use:enhance={pending.enhance('update', submitUpdate, { error: false })}>
					<SubmitButton size="sm" variant="outline" disabled={!release?.available} pending={pending.is('update') || updateState === 'updating' || updateState === 'restarting'} pendingLabel={updateState === 'restarting' ? 'Restarting…' : updateState === 'updating' ? 'Downloading…' : 'Starting update…'}>{release?.available ? `Update to ${release.latest}` : release?.error ? 'Update check failed' : release ? 'Up to date' : 'Checking…'}</SubmitButton>
				</form>
			</SettingsRow>
		</Card.Content></Card.Root>
	</section>

	<section aria-labelledby="general-heading" class="mb-6">
		<h2 id="general-heading" class="mb-2 text-sm font-medium text-muted-foreground">General</h2>
		<Card.Root class="py-1">
			<Card.Content class="divide-y">
				<SettingsRow label="CurseForge API key" for="curseforgeApiKey" description={configured ? `Configured: ${preview}. Save it blank to clear it. Stored on the server only.` : 'Needed to search and install CurseForge modpacks. Stored on the server only.'}>
					<form method="post" action="?/save" use:enhance={pending.enhance('save', submit, { error: false })} class="flex items-center gap-2">
						<Input id="curseforgeApiKey" name="curseforgeApiKey" type="password" autocomplete="new-password" placeholder={configured ? 'New key to replace it' : 'Paste API key'} class="w-56" />
						<SubmitButton size="sm" variant="outline" pending={pending.is('save')} pendingLabel="Saving…">Save</SubmitButton>
					</form>
				</SettingsRow>
				<SettingsRow label="Timezone" for="timeZone" description={timeZoneDescription}>
					<form bind:this={timeZoneForm} method="post" action="?/saveTimeZone" use:enhance={pending.enhance('timezone', submitTimeZone, { error: false })} class="flex items-center gap-2">
						<input type="hidden" name="applyMode" value={timeZoneApplyMode} />
						<Input id="timeZone" name="timeZone" list="timeZoneChoices" bind:value={timeZoneInput} placeholder={data.timeZone.detected ?? data.timeZone.effective} autocomplete="off" spellcheck="false" class="w-56" />
						<datalist id="timeZoneChoices">{#each data.timeZone.choices as zone (zone)}<option value={zone}></option>{/each}</datalist>
						<SubmitButton size="sm" variant="outline" pending={pending.is('timezone')} pendingLabel={timeZoneApplyMode === 'restart' ? 'Restarting…' : 'Saving…'}>Save</SubmitButton>
					</form>
				</SettingsRow>
				{#if pendingRestartShards.length > 0}
					<div class="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between" role="status" aria-live="polite">
						<div class="flex items-start gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning sm:flex-1">
							<TriangleAlert class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							<p class="min-w-0">
								<span class="font-medium">Pending restart:</span>
								{pendingRestartShards.map((s) => `${s.name} (${s.timeZone ?? 'UTC'})`).join(', ')}
								{pendingRestartShards.length === 1 ? ' is' : ' are'} still running on an older timezone and will switch to {data.timeZone.effective} on next restart.
							</p>
						</div>
						<Button type="button" size="sm" variant="outline" disabled={pending.is('timezone')} onclick={openPendingRestartDialog}>
							Restart now…
						</Button>
					</div>
				{/if}
			</Card.Content>
		</Card.Root>
	</section>

	<section aria-labelledby="https-heading">
		<h2 id="https-heading" class="mb-2 text-sm font-medium text-muted-foreground">LAN HTTPS access</h2>
		{#if httpsMessage}<p class="mb-3 rounded-md border bg-muted/30 p-3 text-sm" role="status" aria-live="polite">{httpsMessage}</p>{/if}
		{#if httpsApplyState === 'failed'}<p class="mb-3 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert">The last HTTPS settings apply failed. Check the deployment logs and try again.</p>{/if}
		<Card.Root class="py-1">
			<Card.Content>
				<form method="post" action="?/saveHttps" use:enhance={pending.enhance('https', submitHttps, { error: false })} class="divide-y">
					<SettingsRow label="Enable LAN HTTPS" for="httpsEnabled" description="Expose the optional HTTPS gateway on port 25555 on every IPv4 host interface.">
						<!-- Posts httpsEnabled=on when checked, nothing when off, like the old checkbox. -->
						<Switch id="httpsEnabled" name="httpsEnabled" checked={httpsSettings.enabled} />
					</SettingsRow>
					<SettingsRow label="Certificate host or IPv4 address" for="httpsHost" description="Added to the certificate as its Subject Alternative Name.">
						<Input id="httpsHost" name="httpsHost" value={httpsSettings.host} placeholder="192.168.50.7" autocomplete="off" spellcheck="false" class="w-64" />
					</SettingsRow>
					<SettingsRow label="Canonical origin" for="httpsOrigin" description="With HTTPS on: https://, the certificate host, then :25555.">
						<Input id="httpsOrigin" name="httpsOrigin" value={httpsSettings.origin} placeholder="https://192.168.50.7:25555" autocomplete="off" spellcheck="false" class="w-64" />
					</SettingsRow>
					<SettingsRow label="Allowed browser origins" for="httpsOrigins" description="Comma-separated exact origins, one per browser URL. Paths, wildcards and query strings are rejected.">
						<Textarea id="httpsOrigins" name="httpsOrigins" rows={2} spellcheck="false" class="min-h-0 w-64" value={httpsSettings.origins} />
					</SettingsRow>
					<div class="flex items-center justify-between gap-3 py-3">
						<p class="text-sm text-muted-foreground">Applying recreates the deployment; this page may reconnect.</p>
						<SubmitButton size="sm" pending={pending.is('https') || httpsApplyState === 'applying'} pendingLabel="Applying…">Save and apply</SubmitButton>
					</div>
				</form>
			</Card.Content>
		</Card.Root>
	</section>
</div>

<Dialog.Root bind:open={timeZoneDialogOpen}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>Apply timezone {targetTimeZone}?</Dialog.Title>
			<Dialog.Description>
				A running server only picks up a new timezone when its container is recreated. Restarting disconnects players and takes roughly 1–2 minutes while each server boots.
			</Dialog.Description>
		</Dialog.Header>
		<div class="flex flex-col gap-2">
			<p class="text-xs font-medium text-muted-foreground">
				Affected running {affectedRunningShards.length === 1 ? 'server' : 'servers'} ({affectedRunningShards.length})
			</p>
			<ul class="flex flex-col gap-1.5 rounded-md border bg-muted/30 p-3 text-sm">
				{#each affectedRunningShards as shard (shard.id)}
					<li class="flex items-center justify-between gap-2">
						<span class="min-w-0 truncate font-medium">{shard.name}</span>
						<span class="shrink-0 text-xs text-muted-foreground">
							{#if shard.busy}
								Busy — will update on next start
							{:else}
								{shard.timeZone ?? 'UTC'} → {targetTimeZone}
							{/if}
						</span>
					</li>
				{/each}
			</ul>
		</div>
		<Dialog.Footer class="flex-col-reverse gap-2 sm:flex-row sm:justify-end">
			<Button type="button" variant="ghost" onclick={() => { timeZoneDialogOpen = false; }}>Cancel</Button>
			<Button type="button" variant="outline" onclick={() => void confirmTimeZoneApply('defer')}>Save for next start</Button>
			<Button type="button" variant="destructive" disabled={restartableShards.length === 0} onclick={() => void confirmTimeZoneApply('restart')}>
				Save and restart now
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
