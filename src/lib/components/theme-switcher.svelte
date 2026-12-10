<script lang="ts">
	import { Palette } from '@lucide/svelte';
	import { setMode, setTheme, theme, userPrefersMode } from 'mode-watcher';
	import { buttonVariants } from '$lib/components/ui/button';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { THEMES, getThemeById } from '$lib/client/themes';

	let activeTheme = $derived(getThemeById(theme.current));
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
		<DropdownMenu.Label>Themes</DropdownMenu.Label>
		<DropdownMenu.RadioGroup value={activeTheme.id} onValueChange={setTheme}>
			{#each THEMES as option (option.id)}
				<DropdownMenu.RadioItem value={option.id} closeOnSelect={true}>
					<span class="inline-flex size-4 shrink-0 items-center justify-center rounded-full border border-border/80" style:background-color={option.swatches.background} aria-hidden="true">
						<span class="size-2 rounded-full" style:background-color={option.swatches.accent}></span>
					</span>
					<span class="truncate">{option.shortName}</span>
				</DropdownMenu.RadioItem>
			{/each}
		</DropdownMenu.RadioGroup>
		<DropdownMenu.Separator />
		<DropdownMenu.Label>Appearance</DropdownMenu.Label>
		<DropdownMenu.RadioGroup value={userPrefersMode.current} onValueChange={(value) => {
			if (value === 'light' || value === 'dark' || value === 'system') setMode(value);
		}}>
			<DropdownMenu.RadioItem value="light">Light</DropdownMenu.RadioItem>
			<DropdownMenu.RadioItem value="dark">Dark</DropdownMenu.RadioItem>
			<DropdownMenu.RadioItem value="system">System</DropdownMenu.RadioItem>
		</DropdownMenu.RadioGroup>
	</DropdownMenu.Content>
</DropdownMenu.Root>
