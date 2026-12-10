<script lang="ts">
	import { Palette } from '@lucide/svelte';
	import { setMode, setTheme, theme, userPrefersMode } from 'mode-watcher';
	import { buttonVariants } from '$lib/components/ui/button';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import {
		DEFAULT_THEMES,
		WORLDWEAVER_THEMES,
		applyTheme,
		getThemeById,
		resolveActiveThemeId,
		type ThemeId
	} from '$lib/client/themes';

	let activeThemeId = $derived(resolveActiveThemeId(theme.current, userPrefersMode.current));
	let activeTheme = $derived(getThemeById(activeThemeId));

	function handleSelect(value: string): void {
		applyTheme(value as ThemeId, { setTheme, setMode });
	}
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger
		class={buttonVariants({ variant: 'ghost', size: 'icon' })}
		aria-label={`Change theme (current: ${activeTheme.name})`}
		title={`Theme: ${activeTheme.shortName}`}
	>
		<Palette />
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="end" class="w-60">
		<DropdownMenu.RadioGroup value={activeThemeId} onValueChange={handleSelect}>
			<DropdownMenu.Label>Themes</DropdownMenu.Label>
			{#each WORLDWEAVER_THEMES as option (option.id)}
				<DropdownMenu.RadioItem value={option.id} closeOnSelect={true}>
					<span
						class="inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-border/80"
						style:background-color={option.swatches.background}
						aria-hidden="true"
					>
						<span class="size-2 rounded-full" style:background-color={option.swatches.accent}></span>
					</span>
					<span class="flex min-w-0 flex-1 flex-col">
						<span class="truncate font-medium leading-tight">{option.shortName}</span>
						<span class="text-xs text-muted-foreground">{option.mode === 'dark' ? 'Dark' : 'Light'}</span>
					</span>
				</DropdownMenu.RadioItem>
			{/each}
			<DropdownMenu.Separator />
			<DropdownMenu.Label>Default</DropdownMenu.Label>
			{#each DEFAULT_THEMES as option (option.id)}
				<DropdownMenu.RadioItem value={option.id} closeOnSelect={true}>
					<span
						class="inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-border/80"
						style:background-color={option.swatches.background}
						aria-hidden="true"
					>
						<span class="size-2 rounded-full" style:background-color={option.swatches.accent}></span>
					</span>
					<span class="truncate">{option.name}</span>
				</DropdownMenu.RadioItem>
			{/each}
		</DropdownMenu.RadioGroup>
	</DropdownMenu.Content>
</DropdownMenu.Root>
