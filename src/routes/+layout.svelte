<script lang="ts">
	import './layout.css';
	import favicon from '../favicon.svg';
	import { ModeWatcher, mode, theme } from 'mode-watcher';
	import { LogOut } from '@lucide/svelte';
	import { navigating, page } from '$app/state';
	import { onNavigate } from '$app/navigation';
	import { Button } from '$lib/components/ui/button';
	import { Toaster } from '$lib/components/ui/sonner';
	import ConfirmHost from '$lib/components/confirm-host.svelte';
	import ThemeSwitcher from '$lib/components/theme-switcher.svelte';
	import { cn } from '$lib/utils';

	let { children } = $props();

	const links = [
		{ href: '/shards', label: 'Servers' },
		{ href: '/imports', label: 'Import' },
		{ href: '/settings', label: 'Settings' }
	];
	let bare = $derived(page.url.pathname === '/login' || page.url.pathname === '/setup');

	function isActive(href: string): boolean {
		const path = page.url.pathname;
		return path === href || path.startsWith(`${href}/`) || (href === '/shards' && path === '/trash');
	}

	// Keep the browser chrome color aligned with custom theme backgrounds.
	$effect(() => {
		// Read both dependencies so the meta color follows appearance changes.
		theme.current;
		mode.current;
		const color = getComputedStyle(document.documentElement).getPropertyValue('--background').trim();
		for (const el of document.querySelectorAll('meta[name="theme-color"]')) {
			el.setAttribute('content', color);
		}
	});

	// Cross-fade page content between routes; search-param changes (e.g. file browsing) stay instant.
	onNavigate((navigation) => {
		if (!document.startViewTransition || navigation.from?.url.pathname === navigation.to?.url.pathname) return;
		return new Promise((resolve) => {
			document.startViewTransition(async () => {
				resolve();
				await navigation.complete;
			});
		});
	});
</script>

<ModeWatcher defaultTheme="twilight" />

<svelte:head>
	<link rel="icon" href={favicon} />
	<title>Worldweaver</title>
</svelte:head>

<a href="#main" class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[60] focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:shadow-md">Skip to content</a>

{#if navigating.to}
	<div class="fixed inset-x-0 top-0 z-[60] h-0.5 overflow-hidden" role="progressbar" aria-label="Loading page">
		<div class="h-full w-2/5 bg-brand [animation:ww-progress_1s_var(--ease-out)_infinite]"></div>
	</div>
{/if}

<header class="sticky top-0 z-40 border-b border-border/60 bg-background/75 backdrop-blur-md supports-[backdrop-filter]:bg-background/60 [view-transition-name:header]">
	<div class="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4 sm:gap-6 sm:px-6">
		<a href={bare ? '/login' : '/shards'} aria-label="Worldweaver home" class="flex shrink-0 items-center gap-2 rounded-md text-sm font-semibold tracking-tight">
			<span class="grid size-6 place-items-center rounded-md bg-brand text-xs font-bold text-brand-foreground shadow-sm" aria-hidden="true">W</span>
			<span class="hidden sm:inline">Worldweaver</span>
		</a>
		{#if !bare}
			<nav aria-label="Main" class="-mx-2 flex items-center gap-1 text-sm">
				{#each links as link (link.href)}
					{@const active = isActive(link.href)}
					<a
						href={link.href}
						aria-current={active ? 'page' : undefined}
						class={cn(
							'relative rounded-md px-2.5 py-1.5 text-muted-foreground transition-colors duration-150 hover:text-foreground active:bg-accent active:text-accent-foreground',
							active && 'text-foreground after:absolute after:inset-x-2.5 after:-bottom-[calc(0.75rem+1px)] after:h-0.5 after:rounded-full after:bg-primary'
						)}
					>
						{link.label}
					</a>
				{/each}
			</nav>
		{/if}
		<div class="ml-auto flex items-center gap-1">
		{#if !bare}
			<form action="/logout" method="post">
				<Button type="submit" variant="ghost" size="icon" aria-label="Sign out" title="Sign out"><LogOut /></Button>
			</form>
		{/if}
		<ThemeSwitcher />
		</div>
	</div>
</header>

<main id="main" tabindex="-1" class="outline-none [view-transition-name:page]">
	{@render children()}
</main>

<Toaster position="bottom-right" />
<ConfirmHost />
