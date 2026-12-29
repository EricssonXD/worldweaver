<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import * as Card from '$lib/components/ui/card';
	import { Button, buttonVariants } from '$lib/components/ui/button';
	import * as AlertDialog from '$lib/components/ui/alert-dialog';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import ShardStatus from '$lib/components/shard-status.svelte';
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { FormPending } from '$lib/client/form-pending.svelte';
	import { Input } from '$lib/components/ui/input';
	import ShardNavigation from '$lib/components/shard-navigation.svelte';
	import { createStatsPoller } from '$lib/client/stats-poller';
	import { createVisibleConnection } from '$lib/client/visible-connection';
	import { getCachedStats, cacheStats, clearCachedStats, type UsageStats } from '$lib/client/stats-cache';
	import { onMount } from 'svelte';
	import { ChevronDown } from '@lucide/svelte';
	import '@xterm/xterm/css/xterm.css';
	import type { Terminal } from '@xterm/xterm';
	import type { Socket } from 'socket.io-client';

	let { data } = $props();

	let shard = $derived(data.shard);
	let startup = $derived(data.startup);
	let inconsistency = $derived(data.inconsistency);
	let backupOp = $derived(data.backupOp);
	let terminalTransport = $derived(data.terminalTransport);
	type CurrentStats = UsageStats;
	let stats = $state<CurrentStats | null>(null);
	let statsLoading = $state(false);
	// $state(data.x) trips state_referenced_locally; these are intentional one-time
	// snapshots (mutated later by events/status stream), so wrap the reads in an IIFE.
	let runtimeState = $state((() => data?.runtimeState ?? 'stopped')());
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
	let lastTerminalError: string | null = null;
	let logEventSource: EventSource | null = null;
	let pullEventSource: EventSource | null = null;
	const statsPoller = createStatsPoller(() => void refreshStats());
	let statsRequestInFlight = false;
	let statsFetched = false;
	let statusWasStopped = false;
	let pullProgress = $state<string[]>([]);
	let pullError = $state<string | null>(null);
	const stopForms: Record<number, HTMLFormElement | undefined> = {};

	let packVersionId = $derived(data.shard.packVersionId);
	let packUpdate = $state<{ versionId: string; versionNumber: string; minecraftVersion: string | null } | null>(null);
	let dismissedVersionId = $state((() => data.shard.dismissedPackVersionId)());
	let packCheckError = $state<string | null>(null);
	let updateError = $state<string | null>(null);
	let updateOp = $state<{ status: string; message: string } | null>((() => data.updateOp)());
	const isActive = (op: { status: string } | null) => op?.status === 'queued' || op?.status === 'running';
	let updating = $derived(isActive(updateOp));

	$effect(() => {
		if (!packVersionId) return;
		const controller = new AbortController();
		packUpdate = null;
		packCheckError = null;
		void (async () => {
			try {
				const response = await fetch(`/shards/${data.shard.id}/pack-update`, { cache: 'no-store', signal: controller.signal });
				const body = await response.json();
				if (controller.signal.aborted) return;
				if (response.ok) packUpdate = body;
				else packCheckError = body?.message ?? 'Try again later';
			} catch {
				if (!controller.signal.aborted) packCheckError = 'Try again later';
			}
		})();
		return () => controller.abort();
	});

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
		logEventSource.addEventListener('done', () => {
			logEventSource?.close();
			logEventSource = null;
			logConnected = false;
		});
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
				lastTerminalError = null;
			});
			socket.on('terminal:history', (history: string) => {
				terminal?.reset();
				writeTerminalRaw(history);
			});
			socket.on('terminal:output', (output: string) => writeTerminalRaw(output));
			socket.on('terminal:error', (message: string) => {
				if (message !== lastTerminalError) {
					lastTerminalError = message;
					writeTerminal(`\r\n[ERROR] ${message}`);
				}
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

	async function refreshStats() {
		if (statsRequestInFlight) return;
		statsRequestInFlight = true;
		statsLoading = !statsFetched; // background polls are silent; only the first fetch shows "Updating…"
		const shardId = shard.id;
		try {
			const response = await fetch(`/shards/${shard.id}/stats`, { cache: 'no-store' });
			if (response.ok) {
				const body = (await response.json()) as { stats: CurrentStats | null };
				if (body.stats && runtimeState === 'running' && shard.id === shardId) {
					stats = body.stats;
					cacheStats(data.ownerId, shardId, body.stats);
				}
			}
		} catch {
			// Keep the last available sample when a refresh fails.
		} finally {
			statsLoading = false;
			statsFetched = true;
			statsRequestInFlight = false;
		}
	}

	/** /stats runs `docker stats`: poll only while this tab is visible and the shard is running. */
	function syncStatsPolling() {
		if (runtimeState !== 'running') {
			stats = null;
			clearCachedStats(data.ownerId, shard.id);
		} else if (!stats) {
			stats = getCachedStats(data.ownerId, shard.id) ?? null;
		}
		statsPoller.setActive(document.visibilityState === 'visible' && runtimeState === 'running');
	}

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
				const [{ Terminal }, { FitAddon }, { Unicode11Addon }] = await Promise.all([
					import('@xterm/xterm'),
					import('@xterm/addon-fit'),
					import('@xterm/addon-unicode11')
				]);
				if (disposed) return;

				terminal = new Terminal({
				convertEol: true,
				disableStdin: terminalTransport !== 'pty' || runtimeState !== 'running',
				cursorStyle: 'underline',
				cursorBlink: true,
				fontSize: 14,
				fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
				// Keep in sync with --terminal-bg below so the padding and scrollbar track blend with the canvas.
				theme: { background: '#0c0c0c' },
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

			// Firefox flickers the WebGL canvas while the page scrolls; its DOM renderer is smooth.
			if (!/firefox/i.test(navigator.userAgent)) {
				try {
					const { WebglAddon } = await import('@xterm/addon-webgl');
					if (disposed || !terminal) return;
					const webglAddon = new WebglAddon();
					webglAddon.onContextLoss(() => webglAddon.dispose());
					terminal.loadAddon(webglAddon);
				} catch {
					// Keep xterm's DOM renderer when WebGL is unavailable.
				}
			}

			fitAddon.fit();
			// onResize below already forwards real col/row changes to the PTY.
			resizeObserver = new ResizeObserver(() => fitAddon.fit());
			resizeObserver.observe(terminalContainer);
			if (terminalTransport === 'pty') {
				terminal.onData((input) => terminalSocket?.emit('terminal:input', { data: input }));
				terminal.onResize(({ cols, rows }) => terminalSocket?.emit('terminal:resize', { cols, rows }));
			}
			terminalReady = true;
			if (runtimeState === 'running' && terminalTransport === 'pty') await connectPty();
			else connectLogs();
			} catch (error) {
				terminalError = error instanceof Error ? error.message : String(error);
				console.error('Terminal initialization failed', error);
			}
		})();

		if (runtimeState === 'starting') connectPullProgress();
		const statusConnection = createVisibleConnection(() => {
			const statusEventSource = new EventSource(`/shards/${shard.id}/status`);
			statusEventSource.addEventListener('state', (event) => {
				if (statusEventSource.readyState === EventSource.CLOSED) return;
				if (runtimeState === 'inconsistent') return; // reconciliation is authoritative
				if (event.data !== 'running' && event.data !== 'stopped') return;
				if (event.data === 'stopped') {
					if (runtimeState === 'starting') return;
					statusWasStopped = true;
					runtimeState = 'stopped';
					if (terminalTransport === 'pty') disconnectPty();
					connectLogs();
					return;
				}
				if (statusWasStopped) {
					disconnectLogs();
					if (terminalTransport === 'pty') disconnectPty();
				}
				statusWasStopped = false;
				runtimeState = 'running';
				if (terminalTransport === 'legacy') connectLogs();
			});
			statusEventSource.addEventListener('update', (event) => {
				if (statusEventSource.readyState === EventSource.CLOSED) return;
				const op = JSON.parse(event.data) as { status: string; message: string } | null;
				const finished = updating && !isActive(op);
				updateOp = op?.status === 'succeeded' ? null : op;
				// Reload only once the update ends: reloading remounts the terminal.
				if (finished) {
					if (op?.status === 'succeeded') toast.success(op.message);
					void invalidateAll();
				}
			});
			return statusEventSource;
		});
		const syncVisibility = () => {
			statusConnection.setVisible(document.visibilityState === 'visible');
			syncStatsPolling();
		};
		document.addEventListener('visibilitychange', syncVisibility);
		syncVisibility();

		return () => {
			disposed = true;
			resizeObserver?.disconnect();
			document.removeEventListener('visibilitychange', syncVisibility);
			statsPoller.stop();
			stopPtyRetry();
			disconnectPty();
			disconnectLogs();
			pullEventSource?.close();
			statusConnection.stop();
			terminal?.dispose();
			terminal = null;
		};
	});

	// Reconnect terminal when runtimeState becomes 'running' after a stop/restart cycle.
	// The status stream is authoritative for Docker state; when the container comes
	// back, this effect reconnects the terminal without a page reload.
	$effect(() => {
		data;
		syncStatsPolling();
		if (runtimeState === 'starting') connectPullProgress();
		if (runtimeState === 'running' && terminalTransport === 'pty' && terminalReady) startPtyRetry();
		else stopPtyRetry();
	});

	type ActionSubmit = () => (input: {
		result: { type: string; data?: unknown };
		update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void>;
	}) => Promise<void>;

	const pending = new FormPending();
	const actionToasts: Record<string, string> = {
		start: 'Start requested',
		stop: 'Stop requested',
		restart: 'Restart requested',
		cancel: 'Startup cancelled'
	};
	// Failures already print to the terminal; the toast makes them visible when it is scrolled away.
	const lifecycle = (key: string) => pending.enhance(key, submitAction, { success: actionToasts[key.split(':')[0]] });

	const submitUpdate = pending.enhance('update', () => {
		updateError = null;
		return async ({ result, update }) => {
			// Success redirects back to this page; the status stream reports progress without a reload.
			if (result.type === 'redirect' && result.location === `/shards/${shard.id}`) updateOp = { status: 'queued', message: '' };
			else if (result.type === 'failure') updateError = (result.data as { message?: string })?.message ?? 'Update failed';
			else await update({ reset: false, invalidateAll: false });
		};
	});

	const submitDismiss = pending.enhance('dismissUpdate', ({ formData }) => async ({ result }) => {
		// Kept local: reloading the page data remounts the terminal.
		if (result.type === 'success') dismissedVersionId = formData.get('versionId') as string;
	}, { success: 'Update dismissed. You can still install it from Settings' });

	let portConflict = $state<{ id: string; name: string; port: number } | null>(null);

	const submitAction: ActionSubmit = () => {
		return async ({ result, update }) => {
			if (result.type === 'success') {
				const action = result.data as { runtimeState?: string; autoRestart?: boolean; terminalReconnect?: boolean };
				if (action.runtimeState === 'starting' || action.runtimeState === 'running' || action.runtimeState === 'stopped') {
					runtimeState = action.runtimeState;
				}
				if (action.terminalReconnect && terminalTransport === 'pty') disconnectPty();
			} else if (result.type === 'failure') {
				portConflict = (result.data as { portConflict?: { id: string; name: string; port: number } })?.portConflict ?? null;
				writeTerminal(`\r\n[ERROR] ${(result.data as { message?: string })?.message ?? 'Action failed'}`);
			}
			await update({ reset: false, invalidateAll: false });
		};
	};
</script>

<AlertDialog.Root open={portConflict !== null} onOpenChange={(open) => { if (!open) portConflict = null; }}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>Port {portConflict?.port} is in use</AlertDialog.Title>
			<AlertDialog.Description>
				The server <a class="font-medium underline" href={`/shards/${portConflict?.id}`}>{portConflict?.name}</a> using the same port is already running. Stop it or change this server's port, then start again.
			</AlertDialog.Description>
		</AlertDialog.Header>
		<AlertDialog.Footer><AlertDialog.Cancel>Close</AlertDialog.Cancel></AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>

<div class="mx-auto max-w-6xl p-4 sm:p-6">
	<ShardNavigation />

	{#if inconsistency}
		<Card.Root class="mb-4 border-destructive">
			<Card.Header>
				<Card.Title class="text-destructive">Shard is inconsistent</Card.Title>
				<Card.Description>
					Container labels disagree with this shard's manifest. Mutations are blocked until you repair it manually.
				</Card.Description>
			</Card.Header>
			<Card.Content>
				<ul class="flex list-disc flex-col gap-2 pl-5 text-sm">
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
			{#if pullProgress.length > 0}
				<pre class="mt-2 text-xs overflow-auto max-h-48 whitespace-pre-wrap">{#each pullProgress as line}{line}
{/each}</pre>
			{/if}
		</div>
	{:else if startup?.status === 'failed'}
		<div class="mb-4 p-3 rounded-md bg-destructive/10 text-destructive text-sm" role="alert">
			Startup failed: {startup.message}
		</div>
	{/if}

	{#if runtimeState === 'starting'}
		<div class="mb-4 p-3 rounded-md bg-muted text-sm" role="status">
			<p class="font-medium mb-1">Starting server — large modpacks can take several minutes to load…</p>
			<progress class="w-full" aria-label="Starting server"></progress>
		</div>
	{/if}

	<Card.Root class="mb-6 overflow-visible">
		<Card.Header>
			<div class="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h1 class="text-xl font-semibold sm:text-2xl">{shard.displayName}</h1>
					<p class="text-sm text-muted-foreground tabular-nums">{shard.driver} &middot; Port {shard.port}</p>
				</div>
				<ShardStatus state={runtimeState} />
			</div>
		</Card.Header>
		<Card.Content>
			<div class="flex flex-wrap gap-2">
				{#if runtimeState === 'starting'}
					<form method="post" action="?/cancel" use:enhance={lifecycle('cancel')}><SubmitButton variant="destructive" pending={pending.is('cancel')} pendingLabel="Quitting…">Force quit</SubmitButton></form>
				{:else}
					<form method="post" action="?/start" use:enhance={lifecycle('start')}><SubmitButton disabled={runtimeState !== 'stopped'} pending={pending.is('start')} pendingLabel="Starting…">Start</SubmitButton></form>
					<div class="flex gap-px">
						<form method="post" action="?/stop" use:enhance={lifecycle('stop:1')}>
							<input type="hidden" name="level" value="1" />
							<SubmitButton variant="secondary" class="rounded-r-md" disabled={runtimeState !== 'running'} pending={pending.is('stop:1') || pending.is('stop:2') || pending.is('stop:3')} pendingLabel="Stopping…">Stop</SubmitButton>
						</form>
						<!-- Menu items submit these forms so use:enhance and pending states still apply. -->
						{#each [2, 3] as level (level)}
							<form method="post" action="?/stop" use:enhance={lifecycle(`stop:${level}`)} bind:this={stopForms[level]} hidden>
								<input type="hidden" name="level" value={level} />
							</form>
						{/each}
						<DropdownMenu.Root>
							<DropdownMenu.Trigger class={buttonVariants({ variant: 'secondary', size: 'icon', class: 'rounded-l-md' })} disabled={runtimeState !== 'running' || pending.current !== null} aria-label="More stop options" title="More stop options">
								<ChevronDown />
							</DropdownMenu.Trigger>
							<DropdownMenu.Content align="end" class="w-44">
								<DropdownMenu.Item onSelect={() => stopForms[2]?.requestSubmit()}>Send Ctrl+C</DropdownMenu.Item>
								<DropdownMenu.Item variant="destructive" onSelect={() => stopForms[3]?.requestSubmit()}>Stop container</DropdownMenu.Item>
							</DropdownMenu.Content>
						</DropdownMenu.Root>
					</div>
					<form method="post" action="?/restart" use:enhance={lifecycle('restart')}><SubmitButton variant="outline" disabled={runtimeState !== 'running'} pending={pending.is('restart')} pendingLabel="Restarting…">Restart</SubmitButton></form>
				{/if}
				<Button href={`/shards/${shard.id}/files`} variant="outline">Files</Button>
			</div>
			<!-- Health stats share the header card: three one-value cards took a whole row. -->
			<dl class="mt-5 grid grid-cols-2 gap-4 border-t pt-4 text-sm sm:grid-cols-4" aria-label="Shard health">
				<div><dt class="text-xs text-muted-foreground">CPU{#if statsLoading && stats} <span>· Updating…</span>{/if}</dt><dd class:animate-pulse={statsLoading && !!stats} class="font-medium tabular-nums motion-reduce:animate-none">{stats?.cpuPercent != null ? `${stats.cpuPercent.toFixed(1)}%` : 'Unavailable'}</dd></div>
				<div><dt class="text-xs text-muted-foreground">Players</dt><dd class="font-medium tabular-nums">{stats?.players ? `${stats.players.online} / ${stats.players.max}` : 'Unavailable'}</dd></div>
				<div><dt class="text-xs text-muted-foreground">Memory</dt><dd class:animate-pulse={statsLoading && !!stats} class="font-medium tabular-nums motion-reduce:animate-none">{stats ? `${stats.memoryMb.toFixed(0)} / ${shard.memoryMb} MB` : `${(shard.memoryMb / 1024).toFixed(1)} GB allocated`}</dd></div>
				<div><dt class="text-xs text-muted-foreground">Auto-restart</dt><dd class="font-medium">{shard.autoRestart ? 'Enabled' : 'Disabled'}</dd></div>
			</dl>
			{#if updating}
				<div class="mt-3 rounded-xl border bg-muted/20 p-3 text-sm" role="status">
					<p class="mb-1 font-medium">Updating modpack: {updateOp?.message || 'Waiting to start'}</p>
					<progress class="w-full" aria-label="Updating modpack"></progress>
				</div>
			{:else}
				{#if updateError || updateOp}
					<p class="mt-3 rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">
						Modpack update did not finish: {updateError ?? (updateOp?.message || 'No reason was recorded')}
					</p>
				{/if}
				{#if packUpdate && packUpdate.versionId !== dismissedVersionId}
					<div class="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/20 p-3 text-sm">
						<div class="min-w-0">
							<p class="font-medium break-words">Modpack update available: {packUpdate.versionNumber}{packUpdate.minecraftVersion ? ` (Minecraft ${packUpdate.minecraftVersion})` : ''}</p>
							<p class="text-muted-foreground">A backup is made first. A running server is stopped and restarted. Your edits to the pack's config files may be reset.</p>
						</div>
						<div class="flex flex-wrap items-center gap-2">
							<form method="post" action="?/dismissUpdate" use:enhance={submitDismiss}>
								<input type="hidden" name="versionId" value={packUpdate.versionId} />
								<SubmitButton variant="ghost" disabled={pending.current !== null} pending={pending.is('dismissUpdate')} pendingLabel="Dismissing…">Dismiss</SubmitButton>
							</form>
							<form method="post" action="?/update" use:enhance={submitUpdate}>
								<input type="hidden" name="targetVersionId" value={packUpdate.versionId} />
								<SubmitButton disabled={pending.current !== null || runtimeState === 'starting' || runtimeState === 'inconsistent' || !!inconsistency || isActive(backupOp)} pending={pending.is('update')} pendingLabel="Requesting…">Update modpack</SubmitButton>
							</form>
						</div>
					</div>
				{:else if packCheckError}
					<p class="mt-3 text-sm text-muted-foreground">Could not check for modpack updates: {packCheckError}</p>
				{/if}
			{/if}
			{#if backupOp}
				<p class="mt-3 rounded-xl border bg-muted/20 p-3 text-sm" role="status">
					{backupOp.kind === 'BACKUP' ? 'Backup' : 'Restore'} {backupOp.status}: {backupOp.message || 'Working'}
				</p>
			{/if}
		</Card.Content>
	</Card.Root>

	<Card.Root>
		<Card.Header>
			<div class="flex items-center justify-between gap-4">
				<div>
					<h2 class="text-base font-medium">Terminal</h2>
					<Card.Description>
						{terminalTransport === 'pty'
							? 'Type directly in the console for Tab autocomplete, or use the command box below'
							: 'Live server output and RCON commands'}
					</Card.Description>
				</div>
				<div class="flex items-center gap-2 text-xs text-muted-foreground">
					<span class:status-dot-active={logConnected} class:animate-status-pulse={!logConnected && (ptyAttempting || !terminalReady)} class="status-dot" aria-hidden="true"></span>
					<span role="status">
						{logConnected
							? 'Connected'
							: terminalReady
								? ptyAttempting
									? 'Reconnecting…'
									: 'Disconnected'
								: 'Loading…'}
					</span>
				</div>
			</div>
		</Card.Header>
		<Card.Content>
			<!-- `dark` scopes the overlay controls to dark tokens: the console is dark in both themes. -->
			<div class="console-wrapper dark text-foreground">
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
							placeholder="Type a command…"
							disabled={commandBusy || runtimeState !== 'running'}
							autocomplete="off"
						/>
						<SubmitButton variant="outline" disabled={runtimeState !== 'running'} pending={commandBusy} pendingLabel="Sending…">Send</SubmitButton>
					</div>
			</form>
		</Card.Content>
	</Card.Root>
</div>

<style>
	.console-wrapper {
		--terminal-bg: #0c0c0c;
		position: relative;
		/* Card radius (2rem) minus its 1.5rem padding keeps the corners concentric. */
		border-radius: 0.5rem;
		background: var(--terminal-bg);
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
		padding: 0.75rem;
		background: var(--terminal-bg);
	}

	/* xterm.css paints the viewport #000, which showed as a black band around the canvas. */
	:global(.terminal-container .xterm .xterm-viewport) {
		background-color: var(--terminal-bg) !important;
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
		background: var(--muted-foreground);
	}

	.status-dot-active {
		background: var(--success);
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
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--muted);
		color: var(--muted-foreground);
		font: 0.75rem ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		cursor: pointer;
	}

	.history-item {
		transition: color 150ms ease;
	}

	.history-item:hover {
		color: var(--foreground);
	}
</style>
