<script lang="ts">
	import { enhance } from '$app/forms';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Badge } from '$lib/components/ui/badge';
	import { Input } from '$lib/components/ui/input';
	import { onMount } from 'svelte';
	import { ChevronDown } from '@lucide/svelte';
	import '@xterm/xterm/css/xterm.css';
	import type { Terminal } from '@xterm/xterm';
	import type { Socket } from 'socket.io-client';

	let { data } = $props();

	let shard = $derived(data.shard);
	let startup = $derived(data.startup);
	let inconsistency = $derived(data.inconsistency);
	let backups = $derived(data.backups);
	let backupOp = $derived(data.backupOp);
	let terminalTransport = $derived(data.terminalTransport);
	// $state(data.x) trips state_referenced_locally; these are intentional one-time
	// snapshots (mutated later by events/status stream), so wrap the reads in an IIFE.
	let runtimeState = $state((() => data?.runtimeState ?? 'stopped')());
	let autoRestart = $state((() => data?.shard?.autoRestart ?? false)());
	let memoryMb = $state((() => data?.shard?.memoryMb ?? 4096)());
	let mods = $state((() => data?.mods ?? [])());
	let commandInput = $state('');
	let commandHistory = $state<string[]>([]);
	let historyIndex = $state(-1);
	let commandBusy = $state(false);
	let terminalReady = $state(false);
	let terminalError = $state<string | null>(null);
	let logConnected = $state(false);
	let terminalContainer: HTMLDivElement;
	let terminal: Terminal | null = null;
	let terminalSocket: Socket | null = null;
	let terminalAttached = false;
	let ptyConnecting = false;
	let ptyAttempting = $state(false);
	let ptyRetryInterval: ReturnType<typeof setInterval> | undefined;
	let ptyAttemptStartedAt = 0;
	let logEventSource: EventSource | null = null;
	let pullEventSource: EventSource | null = null;
	let statusEventSource: EventSource | null = null;
	let statusWasStopped = false;
	let pullProgress = $state<string[]>([]);
	let pullError = $state<string | null>(null);
	let updateVersions = $state<{ versionId: string; versionNumber: string; releaseDate: string; gameVersions: string[]; loader: string | null }[]>([]);
	let updateError = $state<string | null>(null);

	async function loadUpdateVersions() {
		if (!shard.modrinth) return;
		updateError = null;
		try {
			const res = await fetch(
				`/shards/new/modrinth/versions?project=${encodeURIComponent(shard.modrinth.projectId)}`
			);
			const body = await res.json();
			if (!res.ok) {
				updateError = body.message ?? 'Could not load versions';
			} else {
				// Exclude the currently installed version from the update list.
				updateVersions = body.filter((v: { versionId: string }) => v.versionId !== shard.modrinth?.currentVersionId);
			}
		} catch {
			updateError = 'Could not load versions — catalog unreachable';
		}
	}

	function writeTerminal(text: string) {
		if (!terminal || !text) return;
		terminal.write(text.endsWith('\n') ? text : `${text}\r\n`);
	}

	function writeTerminalRaw(text: string) {
		if (terminal && text) terminal.write(text);
	}

	function connectLogs() {
		if (logEventSource) return;
		logConnected = false;
		logEventSource = new EventSource(`/shards/${shard.id}/logs`);
		logEventSource.onopen = () => (logConnected = true);
		logEventSource.onmessage = (event) => writeTerminal(event.data);
		logEventSource.onerror = () => {
			logConnected = false;
			if (logEventSource?.readyState === EventSource.CLOSED) {
				logEventSource = null;
			}
		};
	}

	function disconnectLogs() {
		logEventSource?.close();
		logEventSource = null;
		logConnected = false;
	}

	// 1s retry loop, guaranteed to keep firing no matter which failure event did
	// (or didn't) fire. The old event-chained schedule died permanently whenever a
	// socket hung mid-connect without emitting connect_error.
	function stopPtyRetry() {
		if (ptyRetryInterval) {
			clearInterval(ptyRetryInterval);
			ptyRetryInterval = undefined;
		}
	}

	function startPtyRetry() {
		if (ptyRetryInterval || runtimeState !== 'running' || !terminal) return;
		ptyRetryInterval = setInterval(() => {
			if (runtimeState !== 'running' || !terminal) {
				stopPtyRetry();
				return;
			}
			// Break attempts that hang silently (server half-up, eaten poll request):
			// without this, terminalSocket stays set and the loop would skip forever.
			if (terminalSocket && !terminalAttached && Date.now() - ptyAttemptStartedAt > 15_000) {
				closePtySocket(terminalSocket);
			}
			if (!terminalSocket && !ptyConnecting) void connectPty();
		}, 1000);
		void connectPty(); // immediate first attempt, don't wait for the first tick
	}

	function closePtySocket(socket: Socket) {
		if (terminalSocket !== socket) return;
		terminalSocket = null;
		terminalAttached = false;
		logConnected = false;
		ptyAttempting = false;
		socket.removeAllListeners();
		socket.disconnect();
	}

	async function connectPty() {
		if (!terminal || ptyConnecting || terminalSocket) return;
		ptyConnecting = true;
		ptyAttempting = true;
		try {
			const { io } = await import('socket.io-client');
			const socket = io({
				path: '/socket.io/',
				transports: ['websocket', 'polling'],
				withCredentials: true,
				autoConnect: false,
				reconnection: false
			});
			terminalSocket = socket;
			ptyAttemptStartedAt = Date.now();
			socket.on('connect', () => {
				logConnected = false;
				terminalAttached = false;
				socket.emit('terminal:attach', {
					shardId: shard.id,
					cols: terminal?.cols ?? 80,
					rows: terminal?.rows ?? 24
				});
			});
			socket.on('terminal:attached', () => {
				logConnected = true;
				terminalAttached = true;
				ptyAttempting = false;
			});
			socket.on('terminal:history', (history: string) => writeTerminalRaw(history));
			socket.on('terminal:output', (output: string) => writeTerminalRaw(output));
			socket.on('terminal:error', (message: string) => {
				writeTerminal(`\r\n[ERROR] ${message}`);
				closePtySocket(socket);
			});
			socket.on('terminal:exit', ({ exitCode }: { exitCode: number }) => {
				if (terminalSocket !== socket) return;
				writeTerminal(`\r\n[PROCESS EXITED: ${exitCode}]`);
				closePtySocket(socket);
			});
			socket.on('connect_error', (error) => {
				console.error('Terminal socket connection failed', error);
				closePtySocket(socket);
			});
			socket.on('disconnect', () => {
				if (terminalSocket !== socket) return;
				terminalSocket = null;
				terminalAttached = false;
				logConnected = false;
			});
			console.log("[INFO] Attempting to connect to docker terminal")
			socket.connect();
		} finally {
			ptyConnecting = false;
		}
	}

	function disconnectPty() {
		const socket = terminalSocket;
		socket?.emit('terminal:detach');
		if (socket) closePtySocket(socket);
		ptyAttempting = false;
	}

	function clearTerminal() {
		terminal?.clear();
	}

	function addCommandToHistory(command: string) {
		commandHistory = [command, ...commandHistory.filter((item) => item !== command)].slice(0, 50);
		historyIndex = -1;
	}

	function handleCommandKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowUp' && commandHistory.length) {
			event.preventDefault();
			historyIndex = Math.min(historyIndex + 1, commandHistory.length - 1);
			commandInput = commandHistory[historyIndex];
		} else if (event.key === 'ArrowDown' && historyIndex >= 0) {
			event.preventDefault();
			historyIndex -= 1;
			commandInput = historyIndex < 0 ? '' : commandHistory[historyIndex];
		}
	}

	type CommandSubmit = (input: { formData: FormData; cancel: () => void }) =>
		| void
		| ((input: {
				result: { type: string; data?: unknown };
				update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void>;
			}) => Promise<void>);

	const submitCommand: CommandSubmit = ({ formData, cancel }) => {
		const command = String(formData.get('command') ?? '').trim();
		if (!command || command.length > 256) {
			cancel();
			writeTerminal(`\r\n[ERROR] Command must be 1-256 characters`);
			return;
		}

		addCommandToHistory(command);
		commandInput = '';
		commandBusy = true;
		writeTerminal(`\r\n> ${command}`);

		if (terminalTransport === 'pty') {
			cancel();
			if (!terminalSocket?.connected || !terminalAttached) {
				commandBusy = false;
				writeTerminal('\r\n[ERROR] Terminal is not connected');
				return;
			}
			terminalSocket.emit('terminal:input', { data: `${command}\n` });
			commandBusy = false;
			return;
		}

		return async ({ result, update }) => {
			commandBusy = false;
			if (result.type === 'success') {
				const output = (result.data as { output?: string } | null)?.output;
				if (output) writeTerminal(output);
			} else {
				const message = (result.data as { message?: string } | null)?.message ?? 'Command failed';
				writeTerminal(`\r\n[ERROR] ${message}`);
			}
			await update({ reset: false, invalidateAll: false });
		};
	};

	function connectPullProgress() {
		if (pullEventSource) return;
		pullProgress = [];
		pullError = null;
		pullEventSource = new EventSource(`/shards/${shard.id}/pull`);
		pullEventSource.onmessage = (event: MessageEvent) => {
			pullProgress = [...pullProgress, event.data].slice(-200);
		};
		pullEventSource.addEventListener('done', () => {
			pullEventSource?.close();
			pullEventSource = null;
			runtimeState = 'running';
		});
		pullEventSource.addEventListener('error', (event: Event) => {
			const messageEvent = event as MessageEvent;
			pullError = messageEvent.data || 'Startup failed';
			pullEventSource?.close();
			pullEventSource = null;
			runtimeState = 'stopped';
		});
	}

	onMount(() => {
		let disposed = false;
		let resizeObserver: ResizeObserver | undefined;

		void (async () => {
			try {
				const [{ Terminal }, { FitAddon }, { Unicode11Addon }, { WebglAddon }, { CanvasAddon }] =
					await Promise.all([
						import('@xterm/xterm'),
						import('@xterm/addon-fit'),
						import('@xterm/addon-unicode11'),
						import('@xterm/addon-webgl'),
						import('@xterm/addon-canvas')
					]);
				if (disposed) return;

				terminal = new Terminal({
				convertEol: true,
				disableStdin: terminalTransport !== 'pty' || runtimeState !== 'running',
				cursorStyle: 'underline',
				cursorBlink: true,
				fontSize: 14,
				fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
				theme: { background: '#1e1e1e' },
				allowProposedApi: true,
				allowTransparency: false
			});

			const fitAddon = new FitAddon();
			terminal.loadAddon(fitAddon);
			const unicodeAddon = new Unicode11Addon();
			terminal.loadAddon(unicodeAddon);
			terminal.unicode.activeVersion = '11';
			terminal.open(terminalContainer);
			if (terminalTransport === 'pty') terminal.focus();

			try {
				if (document.createElement('canvas').getContext('webgl2')) {
					const webglAddon = new WebglAddon();
					webglAddon.onContextLoss(() => webglAddon.dispose());
					terminal.loadAddon(webglAddon);
				} else {
					terminal.loadAddon(new CanvasAddon());
				}
			} catch {
				// Keep xterm's DOM renderer when accelerated rendering is unavailable.
			}

			const fit = () => fitAddon.fit();
			fit();
			resizeObserver = new ResizeObserver(() => {
				fit();
				if (terminalTransport === 'pty') {
					terminalSocket?.emit('terminal:resize', { cols: terminal?.cols, rows: terminal?.rows });
				}
			});
			resizeObserver.observe(terminalContainer);
			if (terminalTransport === 'pty') {
				terminal.onData((input) => terminalSocket?.emit('terminal:input', { data: input }));
				terminal.onResize(({ cols, rows }) => terminalSocket?.emit('terminal:resize', { cols, rows }));
			}
			terminalReady = true;
			// Only connect terminal/logs when the container is actually running
			if (runtimeState === 'running') {
				if (terminalTransport === 'pty') await connectPty();
				else connectLogs();
			}
			} catch (error) {
				terminalError = error instanceof Error ? error.message : String(error);
				console.error('Terminal initialization failed', error);
			}
		})();

		if (runtimeState === 'starting') connectPullProgress();
		statusEventSource = new EventSource(`/shards/${shard.id}/status`);
		statusEventSource.addEventListener('state', (event) => {
			if (runtimeState === 'inconsistent') return; // reconciliation is authoritative
			if (event.data !== 'running' && event.data !== 'stopped') return;
			if (event.data === 'stopped') {
				if (runtimeState === 'starting') return;
				statusWasStopped = true;
				runtimeState = 'stopped';
				if (terminalTransport === 'pty') disconnectPty();
				return;
			}
			if (statusWasStopped && terminalTransport === 'pty') disconnectPty();
			statusWasStopped = false;
			runtimeState = 'running';
		});


		if (shard.modrinth) void loadUpdateVersions();

		return () => {
			disposed = true;
			resizeObserver?.disconnect();
			disconnectPty();
			disconnectLogs();
			pullEventSource?.close();
			statusEventSource?.close();
			terminal?.dispose();
			terminal = null;
		};
	});

	// Reconnect terminal when runtimeState becomes 'running' after a stop/restart cycle.
	// The status stream is authoritative for Docker state; when the container comes
	// back, this effect reconnects the terminal without a page reload.
	$effect(() => {
		data;
		if (runtimeState === 'starting') connectPullProgress();
		if (runtimeState === 'running' && terminalTransport === 'pty' && terminalReady) startPtyRetry();
		else stopPtyRetry();
	});

	type ActionSubmit = () => (input: {
		result: { type: string; data?: unknown };
		update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void>;
	}) => Promise<void>;

	const submitAction: ActionSubmit = () => {
		return async ({ result, update }) => {
			if (result.type === 'success') {
				const action = result.data as { runtimeState?: string; autoRestart?: boolean; terminalReconnect?: boolean };
				if (action.runtimeState === 'starting' || action.runtimeState === 'running' || action.runtimeState === 'stopped') {
					runtimeState = action.runtimeState;
				}
				if (typeof action.autoRestart === 'boolean') autoRestart = action.autoRestart;
				if (action.terminalReconnect && terminalTransport === 'pty') disconnectPty();
			} else if (result.type === 'failure') {
				writeTerminal(`\r\n[ERROR] ${(result.data as { message?: string })?.message ?? 'Action failed'}`);
			}
			await update({ reset: false, invalidateAll: false });
		};
	};
	const submitToggleMod: ActionSubmit = () => {
		return async ({ result, update }) => {
			if (result.type === 'success') {
				const action = result.data as { filename?: string; disabled?: boolean; restarted?: boolean };
				if (action.filename && typeof action.disabled === 'boolean') {
					mods = mods.map((m) => (m.filename === action.filename ? { ...m, disabled: action.disabled! } : m));
				}
				if (action.restarted) runtimeState = 'running';
			} else if (result.type === 'failure') {
				writeTerminal(`\r\n[ERROR] ${(result.data as { message?: string })?.message ?? 'Action failed'}`);
			}
			await update({ reset: false, invalidateAll: false });
		};
	};
</script>

<div class="p-6 max-w-5xl mx-auto">
	<a href="/shards" class="text-sm text-muted-foreground hover:underline mb-4 inline-block">&larr; Back to Shards</a>

	{#if inconsistency}
		<Card.Root class="mb-4 border-destructive">
			<Card.Header>
				<Card.Title class="text-destructive">Shard is inconsistent</Card.Title>
				<Card.Description>
					Container labels disagree with this shard's manifest. Mutations are blocked until you repair it manually.
				</Card.Description>
			</Card.Header>
			<Card.Content>
				<ul class="list-disc pl-5 text-sm space-y-2">
					{#each inconsistency.reasons as reason}
						{#if reason.kind === 'duplicate-container'}
							<li>Container <code>{reason.containerName}</code> duplicates another container with the same shard id. Stop and remove the extra container (<code>docker rm {reason.containerName}</code>).</li>
						{:else}
							<li>Container <code>{reason.containerName}</code> has label <code>{reason.label}</code> = <code>{reason.actual}</code>, expected <code>{reason.expected}</code>. Repair the label or the manifest.</li>
						{/if}
					{/each}
				</ul>
			</Card.Content>
		</Card.Root>
	{/if}

	{#if pullError}
		<div class="mb-4 p-3 rounded-md bg-destructive/10 text-destructive text-sm" role="alert">
			Startup failed: {pullError}
		</div>
	{:else if startup?.status === 'failed'}
		<div class="mb-4 p-3 rounded-md bg-destructive/10 text-destructive text-sm" role="alert">
			Startup failed: {startup.message}
		</div>
	{/if}

	{#if runtimeState === 'starting'}
		<div class="mb-4 p-3 rounded-md bg-muted text-sm" role="status">
			<p class="font-medium mb-1">Starting shard — pulling Docker images...</p>
			{#if pullProgress.length > 0}
				<pre class="text-xs overflow-auto max-h-48 whitespace-pre-wrap">{#each pullProgress as line}{line}
{/each}</pre>
			{:else}
				<p class="text-muted-foreground">Waiting for progress...</p>
			{/if}
		</div>
	{/if}

	<Card.Root class="mb-6 overflow-visible">
		<Card.Header>
			<div class="flex items-center justify-between">
				<div>
					<Card.Title>{shard.displayName}</Card.Title>
					<Card.Description>{shard.driver} &middot; Port {shard.port}</Card.Description>
				</div>
				<Badge variant={runtimeState === 'running' ? 'default' : 'secondary'}>{runtimeState}</Badge>
			</div>
		</Card.Header>
		<Card.Content>
			<form method="post" action="?/setAutoRestart" use:enhance={submitAction} class="mb-4 flex items-center gap-2 text-sm">
				<input id="auto-restart" name="autoRestart" type="checkbox" checked={autoRestart} onchange={(event) => event.currentTarget.form?.requestSubmit()} />
				<label for="auto-restart">Auto-restart server</label>
			</form>
			<div class="flex gap-2">
				{#if runtimeState === 'starting'}
					<form method="post" action="?/cancel" use:enhance={submitAction}><Button type="submit" variant="destructive">Force Quit</Button></form>
				{:else}
					<form method="post" action="?/start" use:enhance={submitAction}><Button type="submit" variant="default" disabled={runtimeState !== 'stopped'}>Start</Button></form>
					<div class="stop-control">
						<form method="post" action="?/stop" use:enhance={submitAction}>
							<input type="hidden" name="level" value="1" />
							<Button type="submit" variant="secondary" disabled={runtimeState !== 'running'}>Stop</Button>
						</form>
						<details class="stop-menu">
							<summary aria-label="More stop options" title="More stop options"><ChevronDown size={16} /></summary>
							<div class="stop-menu-items">
								<form method="post" action="?/stop" use:enhance={submitAction}>
									<input type="hidden" name="level" value="2" />
									<button type="submit" disabled={runtimeState !== 'running'}>Send Ctrl+C</button>
								</form>
								<form method="post" action="?/stop" use:enhance={submitAction}>
									<input type="hidden" name="level" value="3" />
									<button type="submit" disabled={runtimeState !== 'running'}>Stop container</button>
								</form>
							</div>
						</details>
					</div>
					<form method="post" action="?/restart" use:enhance={submitAction}><Button type="submit" variant="outline" disabled={runtimeState !== 'running'}>Restart</Button></form>
				{/if}
				<a href={`/shards/${shard.id}/files`}><Button type="button" variant="outline">Files</Button></a>
			</div>
		</Card.Content>
	</Card.Root>

	<Card.Root class="mb-6">
		<Card.Header>
			<Card.Title>Memory allocation</Card.Title>
			<Card.Description>Changes apply immediately and restart the server if it is running.</Card.Description>
		</Card.Header>
		<Card.Content>
			<form method="post" action="?/updateMemory" class="flex items-end gap-3">
				<div class="flex-1">
					<label for="memoryMb" class="text-sm font-medium mb-1 block">Memory (MB)</label>
					<Input id="memoryMb" name="memoryMb" type="number" bind:value={memoryMb} min="256" max="65536" required />
					<p class="text-xs text-muted-foreground mt-1">{(memoryMb / 1024).toFixed(1)} GB allocated</p>
				</div>
				<Button type="submit" variant="outline">Save memory</Button>
			</form>
		</Card.Content>
	</Card.Root>

	<Card.Root class="mb-6">
		<Card.Header>
			<div class="flex items-center justify-between gap-4">
				<div>
					<Card.Title>Backups</Card.Title>
					<Card.Description>Verifiable local archives of the shard data directory</Card.Description>
				</div>
				<form method="post" action="?/backup" use:enhance={submitAction}>
					<Button type="submit" variant="outline" disabled={runtimeState === 'starting' || backupOp !== null}>
						{backupOp?.kind === 'RESTORE' ? 'Restoring…' : 'Create Backup'}
					</Button>
				</form>
			</div>
		</Card.Header>
		<Card.Content>
			{#if backupOp}
				<p class="text-sm text-muted-foreground mb-3" role="status">
					{backupOp.kind === 'BACKUP' ? 'Backup' : 'Restore'} in progress: {backupOp.message || 'queued'}
				</p>
			{/if}
			{#if backups.length === 0}
				<p class="text-muted-foreground text-sm">No backups yet.</p>
			{:else}
				<div class="grid gap-3">
					{#each backups as backup}
						<div class="flex items-center justify-between gap-3 p-3 rounded-md border border-border">
							<div class="min-w-0">
								<p class="text-sm font-medium truncate">{backup.backupId}</p>
								<p class="text-xs text-muted-foreground">
									{new Date(backup.createdAt).toLocaleString()} &middot; {(backup.archiveSizeBytes / 1024 / 1024).toFixed(1)} MiB &middot; {backup.consistencyMethod}
								</p>
							</div>
							<details>
								<summary class="text-sm cursor-pointer text-muted-foreground hover:text-foreground" aria-label="Restore {backup.backupId}">Restore</summary>
								<div class="mt-2 p-3 rounded-md border border-border bg-muted/50">
									<form method="post" action="?/restore" class="flex items-end gap-3">
										<input type="hidden" name="backupId" value={backup.backupId} />
										<div class="flex-1">
											<label for="restore-{backup.backupId}" class="text-xs font-medium mb-1 block">
													Type <code class="text-destructive font-bold">{shard.slug}</code> and confirm to overwrite current data
												</label>
											<Input id="restore-{backup.backupId}" name="slug" placeholder={shard.slug} required />
										</div>
										<label class="flex items-center gap-2 text-xs mb-2">
											<input type="checkbox" name="confirm" value="on" required />
											Irreversible
										</label>
										<Button type="submit" variant="destructive" size="sm" disabled={backupOp !== null}>Restore</Button>
									</form>
								</div>
							</details>
						</div>
					{/each}
				</div>
			{/if}
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<div class="flex items-center justify-between gap-4">
				<div>
					<Card.Title>Console</Card.Title>
					<Card.Description>
						{terminalTransport === 'pty'
							? 'Type directly in the console for Tab autocomplete, or use the command box below'
							: 'Live server output and RCON commands'}
					</Card.Description>
				</div>
				<div class="flex items-center gap-2 text-xs text-muted-foreground">
					<span class:status-dot-active={logConnected} class="status-dot"></span>
					{logConnected
						? 'Connected'
						: terminalReady
							? ptyAttempting
								? 'Reconnecting...'
								: 'Disconnected'
							: 'Loading...'}
				</div>
			</div>
		</Card.Header>
		<Card.Content>
			<div class="console-wrapper">
				<div class="terminal-actions">
					<Button variant="ghost" size="sm" onclick={clearTerminal}>Clear</Button>
				</div>
				<div bind:this={terminalContainer} class="terminal-container" aria-label="Server terminal">
					{#if terminalError}
						<div class="terminal-error">Terminal failed to initialize: {terminalError}</div>
					{/if}
				</div>
			</div>

			<form method="post" action="?/command" use:enhance={submitCommand} class="command-input">
					{#if commandHistory.length}
						<div class="history" aria-label="Command history">
							{#each commandHistory as command}
								<button type="button" class="history-item" onclick={() => (commandInput = command)}>{command}</button>
							{/each}
						</div>
					{/if}
					<div class="flex gap-2">
						<Input
							name="command"
							bind:value={commandInput}
							onkeydown={handleCommandKeydown}
							oninput={() => (historyIndex = -1)}
							placeholder="Type a command..."
							disabled={commandBusy || runtimeState !== 'running'}
							autocomplete="off"
						/>
						<Button type="submit" variant="outline" disabled={commandBusy || runtimeState !== 'running'}>
							{commandBusy ? 'Sending...' : 'Send'}
						</Button>
					</div>
			</form>
		</Card.Content>
	</Card.Root>

	{#if shard.modrinth}
		<Card.Root>
			<Card.Header>
				<Card.Title>Update Modpack</Card.Title>
				<Card.Description>
					A pre-update backup is created automatically before the new version is installed.
				</Card.Description>
			</Card.Header>
			<Card.Content>
				{#if updateError}
					<div class="mb-3 p-3 rounded-md bg-destructive/10 text-destructive text-sm">{updateError}</div>
				{/if}
				<form method="post" action="?/update" class="flex items-end gap-3">
					<div class="flex-1">
						<label for="updateVersion" class="text-sm font-medium mb-1 block">Target Version</label>
						<select
							id="updateVersion"
							name="targetVersionId"
							class="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
							required
						>
							<option value="">Select a version...</option>
							{#each updateVersions as v}
								<option value={v.versionId}>
									{v.versionNumber} · {v.loader ?? 'auto'} · MC {v.gameVersions?.[0] ?? '?'}
								</option>
							{/each}
						</select>
					</div>
					<Button type="submit" variant="outline" disabled={updateVersions.length === 0}>
						Update Modpack
					</Button>
				</form>
			</Card.Content>
		</Card.Root>
	{/if}

	{#if shard.modrinth}
		<Card.Root class="mb-6">
			<Card.Header>
				<Card.Title>Mods</Card.Title>
				<Card.Description>
					Disabled mods are renamed to .disabled and excluded from re-install on the next start.
					Toggling while the server is running restarts it to apply.
				</Card.Description>
			</Card.Header>
			<Card.Content>
				{#if mods.length === 0}
					<p class="text-muted-foreground text-sm">No mods found yet — start the server once to install the modpack.</p>
				{:else}
					<ul class="divide-y divide-border">
						{#each mods as mod (mod.filename)}
							<li class="flex items-center justify-between gap-3 py-2">
								<span class="text-sm font-mono truncate" title={mod.filename}>{mod.filename}</span>
								<form method="post" action="?/toggleMod" use:enhance={submitToggleMod}>
									<input type="hidden" name="filename" value={mod.filename} />
									<label class="flex items-center gap-2 text-sm cursor-pointer select-none">
										<input
											type="checkbox"
											checked={mod.disabled}
											onchange={(event) => event.currentTarget.form?.requestSubmit()}
											disabled={runtimeState === 'starting'}
										/>
										<span>{mod.disabled ? 'Disabled' : 'Enabled'}</span>
									</label>
								</form>
							</li>
						{/each}
					</ul>
				{/if}
			</Card.Content>
		</Card.Root>
	{/if}

	<Card.Root class="border-destructive">
		<Card.Header>
			<Card.Title>Danger Zone</Card.Title>
			<Card.Description>Permanently delete this shard and move its files to trash</Card.Description>
		</Card.Header>
		<Card.Content>
			<form method="post" action="?/delete" class="flex items-end gap-3">
				<div class="flex-1">
					<label for="confirmSlug" class="text-sm font-medium mb-1 block">
						Type <code class="text-destructive font-bold">{shard.slug}</code> to confirm
					</label>
					<Input id="confirmSlug" name="confirmSlug" placeholder={shard.slug} required />
				</div>
				<Button type="submit" variant="destructive" disabled={runtimeState === 'starting'}>
					Delete Shard
				</Button>
			</form>
		</Card.Content>
	</Card.Root>
</div>

<style>
	.stop-control {
		position: relative;
		display: flex;
		gap: 1px;
	}

	.stop-menu summary {
		display: grid;
		place-items: center;
		width: 2.25rem;
		height: 2.25rem;
		border-radius: 9999px;
		background: hsl(var(--secondary));
		color: hsl(var(--secondary-foreground));
		cursor: pointer;
		list-style: none;
	}

	.stop-menu summary::-webkit-details-marker { display: none; }
	.stop-menu summary:focus-visible { outline: 3px solid hsl(var(--ring) / 0.3); }
	.stop-menu-items {
		position: absolute;
		right: 0;
		z-index: 10;
		margin-top: 0.35rem;
		min-width: 9rem;
		padding: 0.25rem;
		border: 1px solid hsl(var(--border));
		border-radius: 0.5rem;
		background: hsl(var(--background));
		box-shadow: 0 4px 12px hsl(var(--foreground) / 0.12);
	}

	.stop-menu-items button {
		width: 100%;
		padding: 0.45rem 0.6rem;
		border-radius: 0.35rem;
		text-align: left;
		font-size: 0.875rem;
	}

	.stop-menu-items button:hover:not(:disabled) { background: hsl(var(--muted)); }
	.stop-menu-items button:disabled { opacity: 0.5; }

	.console-wrapper {
		position: relative;
		border: 1px solid hsl(var(--border));
		border-radius: 0.5rem;
		background: #1e1e1e;
		overflow: hidden;
	}

	.terminal-container {
		height: 28rem;
		min-height: 20rem;
		box-sizing: border-box;
	}

	:global(.terminal-container .xterm) {
		width: 100%;
		height: 100%;
		box-sizing: border-box;
		padding: 0.5rem;
	}

	.terminal-actions {
		position: absolute;
		top: 0.35rem;
		right: 0.5rem;
		z-index: 1;
		display: flex;
		gap: 0.25rem;
		opacity: 0;
		transition: opacity 150ms ease;
	}

	.console-wrapper:hover .terminal-actions,
	.console-wrapper:focus-within .terminal-actions {
		opacity: 1;
	}

	.status-dot {
		display: inline-block;
		width: 0.45rem;
		height: 0.45rem;
		border-radius: 999px;
		background: hsl(var(--muted-foreground));
	}

	.status-dot-active {
		background: hsl(var(--primary));
	}

	.terminal-error {
		padding: 1rem;
		color: #fca5a5;
		font: 0.8rem ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
	}

	.command-input {
		position: relative;
		margin-top: 0.75rem;
	}

	.history {
		display: flex;
		gap: 0.35rem;
		max-width: 100%;
		overflow-x: auto;
		margin-bottom: 0.4rem;
	}

	.history-item {
		max-width: 18rem;
		padding: 0.2rem 0.65rem;
		border: 1px solid hsl(var(--border));
		border-radius: 999px;
		background: hsl(var(--muted));
		color: hsl(var(--muted-foreground));
		font: 0.75rem ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		cursor: pointer;
	}

	.history-item:hover {
		color: hsl(var(--foreground));
	}
</style>
