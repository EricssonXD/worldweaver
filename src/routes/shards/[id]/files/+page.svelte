<script lang="ts">
	import { deserialize, enhance } from '$app/forms';
	import { actionResultError } from '$lib/client/action-result';
	import { invalidateAll } from '$app/navigation';
	import * as Card from '$lib/components/ui/card';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import ShardNavigation from '$lib/components/shard-navigation.svelte';
	import SubmitButton from '$lib/components/submit-button.svelte';
	import { FormPending } from '$lib/client/form-pending.svelte';
	import { confirmDialog } from '$lib/client/confirm.svelte';
	import { toast } from 'svelte-sonner';
	import {
		Archive,
		ArrowDownToLine,
		ArrowRight,
		Copy,
		Download,
		File as FileIcon,
		Folder,
		FolderPlus,
		MoreHorizontal,
		Pencil,
		Plus,
		RefreshCw,
		Search as SearchIcon,
		Trash2,
		Upload
	} from '@lucide/svelte';

	let { data } = $props();
	let shard = $derived(data.shard);
	let listing = $derived(data.listing);
	let search = $derived(data.search);
	let preview = $state<{ name: string; content: string; truncated: boolean; binary: boolean } | null>(null);
	let previewError = $state<string | null>(null);
	let loading = $state(false);
	let selectedPaths = $state<string[]>([]);
	let dialogMode = $state<'new-file' | 'new-folder' | 'rename' | 'url' | null>(null);
	let dialogPath = $state('');
	let dialogName = $state('');
	let dialogSourceName = $state('');
	let dialogUrl = $state('');
	let clipboard = $state<{ mode: 'copy' | 'move'; paths: string[] } | null>(null);
	let editorPath = $state<string | null>(null);
	let editorContent = $state('');
	let actionDialog: HTMLDialogElement;
	let editorDialog: HTMLDialogElement;
	let uploadInput: HTMLInputElement;
	let folderInput: HTMLInputElement;
	let uploadError = $state<string | null>(null);
	let uploading = $state(false);
	let urlBusy = $state(false);
	const pending = new FormPending();

	const currentDirectory = $derived(listing?.path ?? search?.path ?? '');
	const segments = $derived(currentDirectory === '' ? [] : currentDirectory.split('/'));
	const selectedCount = $derived(selectedPaths.length);
	const visiblePaths = $derived(
		search ? search.results.map((result) => result.path) : listing?.entries.map((entry) => (listing.path ? `${listing.path}/${entry.name}` : entry.name)) ?? []
	);
	const allVisibleSelected = $derived(visiblePaths.length > 0 && visiblePaths.every((path) => selectedPaths.includes(path)));

	function dirHref(relPath: string): string {
		return `/shards/${shard.id}/files?path=${encodeURIComponent(relPath)}`;
	}

	function crumbPath(index: number): string {
		return segments.slice(0, index + 1).join('/');
	}

	function isSelected(path: string): boolean {
		return selectedPaths.includes(path);
	}

	function toggleSelection(path: string): void {
		selectedPaths = isSelected(path) ? selectedPaths.filter((item) => item !== path) : [...selectedPaths, path];
	}

	function toggleAllVisible(): void {
		selectedPaths = allVisibleSelected
			? selectedPaths.filter((path) => !visiblePaths.includes(path))
			: [...new Set([...selectedPaths, ...visiblePaths])];
	}

	function clearSelection(): void {
		selectedPaths = [];
	}

	function openAction(mode: NonNullable<typeof dialogMode>, path = ''): void {
		dialogMode = mode;
		dialogPath = path;
		dialogSourceName = path.split('/').pop() ?? '';
		dialogName = dialogSourceName;
		dialogUrl = '';
		actionDialog.showModal();
	}

	function closeAction(): void {
		actionDialog.close();
		dialogMode = null;
	}

	function actionTitle(): string {
		return ({
			'new-file': 'Create file',
			'new-folder': 'Create folder',
			rename: 'Rename entry',
			url: 'Download from URL'
		} as Record<string, string>)[dialogMode ?? ''] ?? '';
	}

	function actionTarget(): string {
		if (dialogMode === 'new-file') return '?/createFile';
		if (dialogMode === 'new-folder') return '?/createDirectory';
		return '?/rename';
	}

	function actionEnhance() {
		return async ({ result, update }: { result: { type: string; data?: unknown }; update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void> }) => {
			if (result.type === 'failure') {
				previewError = (result.data as { message?: string })?.message ?? 'Operation failed';
				return;
			}
			previewError = null;
			clearSelection();
			closeAction();
			await update({ reset: true, invalidateAll: true });
		};
	}

	function editorEnhance() {
		return async ({ result, update }: { result: { type: string; data?: unknown }; update: (options: { reset: boolean; invalidateAll: boolean }) => Promise<void> }) => {
			if (result.type === 'failure') {
				previewError = (result.data as { message?: string })?.message ?? 'Save failed';
				return;
			}
			previewError = null;
			editorDialog.close();
			await update({ reset: true, invalidateAll: true });
		};
	}

	async function openFile(relPath: string): Promise<void> {
		preview = null;
		previewError = null;
		loading = true;
		try {
			const res = await fetch(`/shards/${shard.id}/files/content?path=${encodeURIComponent(relPath)}`);
			const body = await res.json();
			if (!res.ok) {
				previewError = body.message ?? 'Could not read file';
				return;
			}
			preview = { name: relPath.split('/').pop() ?? relPath, content: body.content, truncated: body.truncated, binary: body.binary };
			editorPath = relPath;
			editorContent = body.content;
			if (!body.binary) editorDialog.showModal();
		} catch {
			previewError = 'Could not read file';
		} finally {
			loading = false;
		}
	}

	function entryPath(entry: { name: string; path?: string }): string {
		return entry.path ?? (listing?.path ? `${listing.path}/${entry.name}` : entry.name);
	}

	function formatBytes(bytes: number): string {
		if (bytes < 1024) return `${bytes} B`;
		if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
		return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
	}

	async function responseMessage(response: Response, fallback: string): Promise<string> {
		const body = await response.json().catch(() => null) as { message?: string; data?: { message?: string } } | null;
		return body?.data?.message ?? body?.message ?? fallback;
	}

	/** POST a form action; shows its failure and returns false, so callers keep clipboard/selection. */
	async function submitFileAction(action: string, form: FormData, fallback: string): Promise<boolean> {
		let message: string | null = fallback;
		try {
			const response = await fetch(action, { method: 'POST', body: form, headers: { 'x-sveltekit-action': 'true' } });
			message = actionResultError(deserialize(await response.text()), fallback);
		} catch {
			// Network error or a non-action response (e.g. a login redirect): keep the fallback message.
		}
		previewError = message;
		return message === null;
	}

	function setClipboard(mode: 'copy' | 'move', paths = selectedPaths): void {
		const uniquePaths = [...new Set(paths)];
		if (!uniquePaths.length) return;
		clipboard = { mode, paths: uniquePaths };
		clearSelection();
		previewError = null;
	}

	function clearClipboard(): void {
		clipboard = null;
	}

	async function pasteClipboard(): Promise<void> {
		if (!clipboard) return;
		const current = clipboard;
		const form = new FormData();
		for (const path of current.paths) form.append('path', path);
		form.set('destinationDir', currentDirectory);
		if (!(await submitFileAction(`?/${current.mode}`, form, `${current.mode === 'copy' ? 'Copy' : 'Move'} failed`))) return;
		if (current.mode === 'move') clipboard = null;
		toast.success(`${current.mode === 'copy' ? 'Copied' : 'Moved'} ${current.paths.length === 1 ? current.paths[0] : `${current.paths.length} entries`}`);
		await invalidateAll();
	}

	async function deleteSelected(): Promise<void> {
		const count = selectedPaths.length;
		const label = count === 1 ? selectedPaths[0] : `${count} entries`;
		if (!count || !(await confirmDialog({ title: `Delete ${label}?`, description: 'Deleted files cannot be recovered. Folders are deleted with everything inside them.', confirmLabel: 'Delete', destructive: true }))) return;
		const form = new FormData();
		for (const path of selectedPaths) form.append('path', path);
		if (!(await submitFileAction('?/delete', form, 'Delete failed'))) return;
		toast.success(count === 1 ? `Deleted ${label}` : `Deleted ${count} entries`);
		clearSelection();
		await invalidateAll();
	}

	async function uploadFiles(files: File[]): Promise<void> {
		if (!files.length) return;
		uploadError = null;
		uploading = true;
		try {
		for (const file of files) {
			const relativePath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
			const path = currentDirectory ? `${currentDirectory}/${relativePath}` : relativePath;
			const response = await fetch(`/shards/${shard.id}/files/upload?path=${encodeURIComponent(path)}`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/octet-stream' },
				body: file
			});
			if (!response.ok) {
				uploadError = await responseMessage(response, `Upload failed: ${file.name}`);
				return;
			}
		}
		toast.success(files.length === 1 ? `Uploaded ${files[0].name}` : `Uploaded ${files.length} files`);
		await invalidateAll();
		} finally {
			uploading = false;
		}
	}

	async function uploadSelected(): Promise<void> {
		const files = Array.from(uploadInput.files ?? []);
		await uploadFiles(files);
		uploadInput.value = '';
	}

	async function uploadFolderSelected(): Promise<void> {
		const files = Array.from(folderInput.files ?? []);
		await uploadFiles(files);
		folderInput.value = '';
	}

	async function submitUrl(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		const path = currentDirectory ? `${currentDirectory}/${dialogName}` : dialogName;
		urlBusy = true;
		try {
			const response = await fetch(`/shards/${shard.id}/files/download-from-url`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ url: dialogUrl, path })
			});
			if (!response.ok) {
				previewError = await responseMessage(response, 'Download failed');
				return;
			}
		} finally {
			urlBusy = false;
		}
		closeAction();
		toast.success(`Downloaded ${dialogName}`);
		await invalidateAll();
	}
</script>

<svelte:head><title>Files · {shard.displayName} · Worldweaver</title></svelte:head>

<div class="mx-auto max-w-6xl p-4 sm:p-6">
	<ShardNavigation />

	<Card.Root>
		<Card.Header class="gap-4">
			<div class="flex flex-wrap items-start justify-between gap-3">
				<div>
					<h1 class="text-base font-medium">Files</h1>
					<Card.Description>{shard.displayName} · /data</Card.Description>
				</div>
				<div class="flex flex-wrap items-center gap-2">
					<details class="relative">
						<summary class="flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-4xl border px-3 text-sm font-medium transition-colors duration-150 hover:bg-muted"><Plus size={15} /> New</summary>
						<div class="absolute right-0 z-20 mt-2 w-44 animate-enter rounded-xl border bg-popover p-1 shadow-lg">
							<button class="block w-full rounded-lg px-3 py-2 text-left text-sm transition-colors duration-150 hover:bg-muted" onclick={() => openAction('new-file')}><FileIcon size={14} class="mr-2 inline" />File</button>
							<button class="block w-full rounded-lg px-3 py-2 text-left text-sm transition-colors duration-150 hover:bg-muted" onclick={() => openAction('new-folder')}><FolderPlus size={14} class="mr-2 inline" />Folder</button>
						</div>
					</details>
					<details class="relative">
						<summary class="flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-4xl border px-3 text-sm font-medium transition-colors duration-150 hover:bg-muted"><Upload size={15} /> Upload</summary>
						<div class="absolute right-0 z-20 mt-2 w-44 animate-enter rounded-xl border bg-popover p-1 shadow-lg">
							<button class="block w-full rounded-lg px-3 py-2 text-left text-sm transition-colors duration-150 hover:bg-muted" onclick={() => uploadInput.click()}>Files</button>
							<button class="block w-full rounded-lg px-3 py-2 text-left text-sm transition-colors duration-150 hover:bg-muted" onclick={() => folderInput.click()}>Folder</button>
						</div>
					</details>
					<Button variant="outline" onclick={() => openAction('url')}><ArrowDownToLine data-icon="inline-start" /> URL</Button>
					<Button variant="outline" size="icon" onclick={() => invalidateAll()} aria-label="Refresh files" title="Refresh"><RefreshCw /></Button>
				</div>
			</div>

			<div class="flex flex-wrap items-center gap-2">
				<form method="get" action={`/shards/${shard.id}/files`} class="flex min-w-64 flex-1 gap-2">
					<input type="hidden" name="path" value={currentDirectory} />
					<Input name="q" value={search?.query ?? ''} placeholder="Search files…" aria-label="Search files" />
					<Button type="submit" variant="outline"><SearchIcon data-icon="inline-start" /> Search</Button>
				</form>
				<form onsubmit={(event) => { event.preventDefault(); uploadSelected(); }} class="hidden">
					<input bind:this={uploadInput} onchange={uploadSelected} type="file" multiple aria-label="Choose files to upload" />
					<input bind:this={folderInput} onchange={uploadFolderSelected} type="file" webkitdirectory aria-label="Choose folder to upload" />
				</form>
				{#if uploading}
					<span class="inline-flex items-center gap-1.5 text-sm text-muted-foreground" role="status"><RefreshCw class="size-3.5 animate-spin" aria-hidden="true" />Uploading…</span>
				{/if}
				{#if clipboard}
					<span class="text-sm text-muted-foreground">{clipboard.paths.length} ready to {clipboard.mode === 'copy' ? 'copy' : 'move'}</span>
					<Button variant="outline" size="sm" onclick={pasteClipboard}><ArrowDownToLine data-icon="inline-start" /> Paste here</Button>
					<Button variant="ghost" size="sm" onclick={clearClipboard}>Cancel</Button>
				{/if}
				{#if selectedCount}
					<span class="text-sm text-muted-foreground tabular-nums">{selectedCount} selected</span>
					<Button variant="destructive" size="sm" onclick={deleteSelected}><Trash2 data-icon="inline-start" /> Delete</Button>
					<Button variant="outline" size="sm" onclick={() => setClipboard('copy')}><Copy data-icon="inline-start" /> Copy</Button>
					<Button variant="outline" size="sm" onclick={() => setClipboard('move')}><ArrowRight data-icon="inline-start" /> Move</Button>
					<Button variant="ghost" size="sm" onclick={clearSelection}>Clear</Button>
				{/if}
			</div>
		</Card.Header>

		<Card.Content>
			{#if (uploadError || previewError) && !dialogMode && !editorPath}
				<p class="mb-3 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{uploadError ?? previewError}</p>
			{/if}

			<nav aria-label="Breadcrumb" class="mb-4 flex flex-wrap items-center gap-1 rounded-md border bg-muted/20 px-3 py-2 text-sm">
				<a href={dirHref('')} class={currentDirectory === '' ? 'font-medium' : 'text-muted-foreground hover:underline'}>data</a>
				{#each segments as segment, i}
					<span class="text-muted-foreground">/</span>
					<a href={dirHref(crumbPath(i))} class={i === segments.length - 1 ? 'font-medium' : 'text-muted-foreground hover:underline'}>{segment}</a>
				{/each}
			</nav>

			{#if search}
				<div class="mb-3 flex items-center justify-between text-sm text-muted-foreground">
					<span>{search.results.length} result{search.results.length === 1 ? '' : 's'} for “{search.query}”</span>
					<a href={dirHref(currentDirectory)} class="hover:underline">Clear search</a>
				</div>
			{/if}

			{#if loading}
				<p class="py-12 text-center text-sm text-muted-foreground" role="status">Loading…</p>
			{:else if search && search.results.length === 0}
				<p class="py-12 text-center text-sm text-muted-foreground">No files match “{search.query}”.</p>
			{:else if listing && listing.entries.length === 0}
				<p class="py-12 text-center text-sm text-muted-foreground">This directory is empty.</p>
			{:else}
				<div class="overflow-x-auto rounded-md border">
					<div class="grid min-w-[620px] grid-cols-[2rem_1fr_7rem_7rem_7rem] items-center gap-2 border-b bg-muted/30 px-3 py-2 text-xs font-medium text-muted-foreground">
						<input type="checkbox" checked={allVisibleSelected} onchange={toggleAllVisible} aria-label="Select all visible files" />
						<span>Name</span><span>Size</span><span>Modified</span><span class="text-right">Actions</span>
					</div>
					{#each search ? search.results : listing?.entries ?? [] as entry}
						{@const path = entryPath(entry)}
						{@const isDirectory = entry.isDirectory}
						<div class="grid min-w-[620px] grid-cols-[2rem_1fr_7rem_7rem_7rem] items-center gap-2 border-b px-3 py-2 transition-colors duration-150 last:border-0 hover:bg-muted/30">
							<input type="checkbox" checked={isSelected(path)} onchange={() => toggleSelection(path)} aria-label={`Select ${path}`} />
							{#if isDirectory}
								<a href={dirHref(path)} class="flex min-w-0 items-center gap-2 truncate font-medium hover:underline"><Folder size={16} class="shrink-0 text-primary" />{path}/</a>
							{:else}
								<button onclick={() => openFile(path)} class="flex min-w-0 items-center gap-2 truncate text-left hover:underline"><FileIcon size={16} class="shrink-0 text-muted-foreground" />{path}</button>
							{/if}
							<span class="text-xs text-muted-foreground tabular-nums">{formatBytes(entry.size)}</span>
							<span class="text-xs text-muted-foreground tabular-nums">{isDirectory ? '—' : new Date(entry.mtimeMs).toLocaleDateString()}</span>
							<div class="flex justify-end gap-1">
								{#if !isDirectory}<a href={`/shards/${shard.id}/files/download?path=${encodeURIComponent(path)}`} download aria-label={`Download ${path}`} class="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"><Download size={15} /></a>{/if}
								<button onclick={() => openAction('rename', path)} aria-label={`Rename ${path}`} class="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"><Pencil size={15} /></button>
								<button onclick={() => setClipboard('move', [path])} aria-label={`Move ${path}`} class="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"><ArrowRight size={15} /></button>
								<details class="relative">
									<summary aria-label={`More actions for ${path}`} class="flex cursor-pointer list-none rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"><MoreHorizontal size={15} /></summary>
									<div class="absolute right-0 z-10 mt-1 w-36 animate-enter rounded-xl border bg-popover p-1 shadow-lg">
										<button class="block w-full rounded-lg px-2 py-1.5 text-left text-xs transition-colors duration-150 hover:bg-muted" onclick={() => setClipboard('copy', [path])}><Copy size={13} class="mr-2 inline" />Copy</button>
										<button class="block w-full rounded-lg px-2 py-1.5 text-left text-xs transition-colors duration-150 hover:bg-muted" onclick={() => { selectedPaths = [path]; deleteSelected(); }}><Trash2 size={13} class="mr-2 inline" />Delete</button>
									</div>
								</details>
							</div>
						</div>
					{/each}
				</div>
			{/if}
		</Card.Content>
	</Card.Root>
</div>

<dialog bind:this={actionDialog} class="m-auto w-[min(92vw,32rem)] open:animate-enter rounded-2xl border bg-popover p-0 text-popover-foreground shadow-xl backdrop:bg-black/40 backdrop:backdrop-blur-[2px]" onclose={() => (dialogMode = null)}>
	{#if dialogMode === 'url'}
		<form onsubmit={submitUrl} class="flex flex-col gap-4 p-6">
			<h2 class="text-lg font-semibold">{actionTitle()}</h2>
			{#if previewError}<p class="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{previewError}</p>{/if}
			<Input bind:value={dialogUrl} type="url" placeholder="https://example.com/file.zip" aria-label="Download URL" required />
			<Input bind:value={dialogName} placeholder="file.zip" aria-label="File name" required />
			<div class="flex justify-end gap-2"><Button type="button" variant="ghost" onclick={closeAction}>Cancel</Button><SubmitButton pending={urlBusy} pendingLabel="Downloading…">Download</SubmitButton></div>
		</form>
	{:else}
		<form method="post" action={actionTarget()} use:enhance={pending.enhance('action', actionEnhance, { error: false })} class="flex flex-col gap-4 p-6">
			<h2 class="text-lg font-semibold">{actionTitle()}</h2>
			{#if previewError}<p class="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{previewError}</p>{/if}
			{#if dialogMode === 'rename'}
				<input type="hidden" name="path" value={dialogPath.includes('/') ? dialogPath.slice(0, dialogPath.lastIndexOf('/')) : ''} />
				<input type="hidden" name="name" value={dialogSourceName} />
				<Input name="newName" bind:value={dialogName} aria-label="New name" required />
			{:else}
				<input type="hidden" name="directory" value={currentDirectory} />
				<Input name="name" bind:value={dialogName} placeholder={dialogMode === 'new-folder' ? 'Folder name' : 'File name'} aria-label={dialogMode === 'new-folder' ? 'Folder name' : 'File name'} required />
			{/if}
			<div class="flex justify-end gap-2"><Button type="button" variant="ghost" onclick={closeAction}>Cancel</Button><SubmitButton pending={pending.is('action')} pendingLabel="Saving…">Save</SubmitButton></div>
		</form>
	{/if}
</dialog>

<dialog bind:this={editorDialog} class="m-auto h-[min(85vh,52rem)] w-[min(94vw,64rem)] open:animate-enter rounded-2xl border bg-popover p-0 text-popover-foreground shadow-xl backdrop:bg-black/40 backdrop:backdrop-blur-[2px]" onclose={() => (editorPath = null)}>
	<form method="post" action="?/edit" use:enhance={pending.enhance('edit', editorEnhance, { success: 'File saved', error: false })} class="flex h-full flex-col gap-4 p-6">
		<div class="flex items-center justify-between gap-3"><div><h2 class="text-lg font-semibold">{preview?.name}</h2><p class="text-sm text-muted-foreground">{editorPath}</p></div><a href={`/shards/${shard.id}/files/download?path=${encodeURIComponent(editorPath ?? '')}`} download class="text-sm text-muted-foreground hover:underline">Download</a></div>
		{#if preview?.truncated}<p class="text-xs text-muted-foreground">File is too large to edit here; this is a read-only preview of the beginning. Download it to see or change the whole file.</p>{/if}
		<input type="hidden" name="path" value={editorPath ?? ''} />
		{#if previewError}<p class="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive" role="alert">{previewError}</p>{/if}

		<textarea name="content" bind:value={editorContent} readonly={preview?.truncated} aria-label="File content" class="min-h-0 flex-1 resize-none rounded-md border bg-muted/20 p-4 font-mono text-sm"></textarea>
		<div class="flex justify-end gap-2"><Button type="button" variant="ghost" onclick={() => editorDialog.close()}>Cancel</Button><SubmitButton disabled={preview?.truncated} pending={pending.is('edit')} pendingLabel="Saving…">Save changes</SubmitButton></div>
	</form>
</dialog>
