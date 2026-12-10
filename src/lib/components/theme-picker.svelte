<script lang="ts">
	import { Check } from '@lucide/svelte';
	import { setMode, setTheme, theme, userPrefersMode } from 'mode-watcher';
	import { THEMES, getThemeById, type ThemeId } from '$lib/client/themes';
	import { cn } from '$lib/utils';
	import * as RadioGroup from '$lib/components/ui/radio-group';
	import { Label } from '$lib/components/ui/label';

	let activeThemeId = $derived(getThemeById(theme.current).id);

	function select(id: ThemeId): void {
		setTheme(id);
	}
</script>

<div role="radiogroup" aria-label="Color theme" class="grid gap-3 sm:grid-cols-3">
	{#each THEMES as option (option.id)}
		{@const selected = activeThemeId === option.id}
		<button
			type="button"
			role="radio"
			aria-checked={selected}
			onclick={() => select(option.id)}
			class={cn(
				'group flex flex-col gap-2.5 rounded-xl border p-3 text-left transition-colors duration-150 hover:border-foreground/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
				selected ? 'border-primary bg-accent/50' : 'border-border bg-card'
			)}
		>
			<div class="flex items-center justify-between gap-2">
				<div class="flex items-center gap-1.5" aria-hidden="true">
					<span
						class="size-4 rounded-full border border-border/80"
						style:background-color={option.swatches.background}
					></span>
					<span
						class="size-4 rounded-full border border-border/80"
						style:background-color={option.swatches.card}
					></span>
					<span
						class="size-4 rounded-full border border-border/80"
						style:background-color={option.swatches.accent}
					></span>
				</div>
				<span
					class={cn(
						'grid size-4 place-items-center rounded-full border transition-colors',
						selected ? 'border-primary bg-primary text-primary-foreground' : 'border-border'
					)}
					aria-hidden="true"
				>
					{#if selected}
						<Check class="size-3" />
					{/if}
				</span>
			</div>
			<div class="flex flex-col gap-0.5">
				<span class="text-sm font-medium leading-snug text-foreground">{option.shortName}</span>
				<span class="text-xs leading-relaxed text-muted-foreground">{option.description}</span>
			</div>
		</button>
	{/each}
</div>

<fieldset class="mt-4">
	<legend class="mb-2 text-sm font-medium">Appearance mode</legend>
	<RadioGroup.Root value={userPrefersMode.current} onValueChange={(value) => {
		if (value === 'light' || value === 'dark' || value === 'system') setMode(value);
	}} class="flex flex-wrap items-center gap-4">
		{#each ['light', 'dark', 'system'] as mode}
			<div class="flex items-center gap-2">
				<RadioGroup.Item id="appearance-{mode}" value={mode} />
				<Label for="appearance-{mode}" class="capitalize">{mode}</Label>
			</div>
		{/each}
	</RadioGroup.Root>
</fieldset>
