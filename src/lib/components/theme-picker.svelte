<script lang="ts">
	import { Check } from '@lucide/svelte';
	import { setMode, setTheme, theme, userPrefersMode } from 'mode-watcher';
	import {
		THEMES,
		applyTheme,
		resolveActiveThemeId,
		type ThemeId
	} from '$lib/client/themes';
	import { cn } from '$lib/utils';

	let activeThemeId = $derived(resolveActiveThemeId(theme.current, userPrefersMode.current));

	function select(id: ThemeId): void {
		applyTheme(id, { setTheme, setMode });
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
