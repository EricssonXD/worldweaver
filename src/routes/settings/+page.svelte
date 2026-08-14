<script lang="ts">
	import { enhance } from '$app/forms';
	import * as Card from '$lib/components/ui/card';
	import * as Field from '$lib/components/ui/field';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { untrack } from 'svelte';

	let { data, form } = $props();
	let configured = $state(untrack(() => data.curseforgeApiKey.configured));
	let preview = $state(untrack(() => data.curseforgeApiKey.preview));
	let updateState = $state<string>(untrack(() => data.updateStatus.state));
	let httpsSettings = $state(untrack(() => data.httpsSettings));
	let httpsApplyState = $state<string>(untrack(() => data.httpsSettingsApply.state));
	let message = $state('');
	let updateMessage = $state('');
	let httpsMessage = $state('');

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

	const submitUpdate = () => {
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

<div class="mx-auto max-w-3xl p-6">
	<div class="mb-6">
		<p class="text-sm font-medium text-primary">Worldweaver</p>
		<h1 class="text-3xl font-bold tracking-tight">Settings</h1>
		<p class="mt-2 text-muted-foreground">Manage integrations used across your shards.</p>
	</div>

	<Card.Root>
		<Card.Header>
			<Card.Title>CurseForge</Card.Title>
			<Card.Description>The API key is stored on the server and is never sent back to the browser.</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if message}<p class="mb-4 rounded-md border bg-muted/30 p-3 text-sm" role="status">{message}</p>{/if}
			{#if form?.message}<p class="mb-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">{form.message}</p>{/if}
			<form method="post" action="?/save" use:enhance={submit} class="flex flex-col gap-4">
				<Field.Field>
					<Field.FieldLabel for="curseforgeApiKey">API key</Field.FieldLabel>
					<Input id="curseforgeApiKey" name="curseforgeApiKey" type="password" autocomplete="new-password" placeholder={configured ? 'Enter a new key to replace it' : 'Paste your CurseForge API key'} />
					<Field.FieldDescription>{configured ? `Configured: ${preview}. Leave blank to clear it.` : 'Required for CurseForge modpack search and installation.'}</Field.FieldDescription>
				</Field.Field>
				<Button type="submit">Save API key</Button>
			</form>
		</Card.Content>
	</Card.Root>

	<Card.Root class="mt-6">
		<Card.Header>
			<Card.Title>LAN HTTPS access</Card.Title>
			<Card.Description>Manage the HTTPS gateway, certificate host, and exact browser origins. Applying changes recreates the deployment.</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if httpsMessage}<p class="mb-4 rounded-md border bg-muted/30 p-3 text-sm" role="status" aria-live="polite">{httpsMessage}</p>{/if}
			{#if httpsApplyState === 'failed'}<p class="mb-4 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert">The last HTTPS settings apply failed. Check the deployment logs and try again.</p>{/if}
			<form method="post" action="?/saveHttps" use:enhance={submitHttps} class="flex flex-col gap-4">
				<Field.FieldGroup class="gap-4">
					<Field.Field>
						<Field.FieldLabel for="httpsEnabled">Enable LAN HTTPS</Field.FieldLabel>
						<label class="flex items-start gap-2 text-sm"><input id="httpsEnabled" name="httpsEnabled" type="checkbox" value="on" checked={httpsSettings.enabled} /><span>Expose the optional HTTPS gateway on port 25555.</span></label>
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="httpsHost">Certificate host or IPv4 address</Field.FieldLabel>
						<Input id="httpsHost" name="httpsHost" value={httpsSettings.host} placeholder="192.168.50.7" autocomplete="off" spellcheck="false" />
						<Field.FieldDescription>The generated certificate includes this host as its Subject Alternative Name.</Field.FieldDescription>
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="httpsBind">HTTPS listen address</Field.FieldLabel>
						<Input id="httpsBind" name="httpsBind" value={httpsSettings.bind} placeholder="0.0.0.0" autocomplete="off" spellcheck="false" />
						<Field.FieldDescription>Use the server's LAN IPv4 address. Localhost:25555 remains the app's HTTP endpoint.</Field.FieldDescription>
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="httpsOrigin">Canonical origin</Field.FieldLabel>
						<Input id="httpsOrigin" name="httpsOrigin" value={httpsSettings.origin} placeholder="https://192.168.50.7:25555" autocomplete="off" spellcheck="false" />
						<Field.FieldDescription>When HTTPS is enabled, use https:// followed by the certificate host and :25555.</Field.FieldDescription>
					</Field.Field>
					<Field.Field>
						<Field.FieldLabel for="httpsOrigins">Allowed browser origins</Field.FieldLabel>
						<textarea id="httpsOrigins" name="httpsOrigins" rows="3" spellcheck="false" class="min-h-20 rounded-md border bg-background px-3 py-2 text-sm" value={httpsSettings.origins}></textarea>
						<Field.FieldDescription>Comma-separated exact origins. Paths, wildcards, and query strings are rejected.</Field.FieldDescription>
					</Field.Field>
				</Field.FieldGroup>
				<Button type="submit" disabled={httpsApplyState === 'applying'}>{httpsApplyState === 'applying' ? 'Applying…' : 'Save and apply HTTPS settings'}</Button>
			</form>
		</Card.Content>
	</Card.Root>

	<Card.Root class="mt-6">
		<Card.Header>
			<Card.Title>Worldweaver updates</Card.Title>
			<Card.Description>Pull the latest published image and restart Worldweaver without using the host shell.</Card.Description>
		</Card.Header>
		<Card.Content>
			{#if updateMessage || updateState === 'complete' || updateState === 'failed'}
				<p class="mb-4 rounded-md border bg-muted/30 p-3 text-sm" role="status">
					{updateMessage || data.updateStatus.message}
				</p>
			{/if}
			<form method="post" action="?/update" use:enhance={submitUpdate}>
				<Button type="submit" disabled={updateState === 'updating' || updateState === 'restarting'}>
					{updateState === 'updating' ? 'Downloading…' : updateState === 'restarting' ? 'Restarting…' : 'Update Worldweaver'}
				</Button>
			</form>
		</Card.Content>
	</Card.Root>
</div>
