<script lang="ts">
	import { Badge } from '$lib/components/ui/badge';
	import { cn } from '$lib/utils';

	let { state }: { state: string } = $props();

	// Status is never color alone: every tone carries a text label.
	const meta: Record<string, { label: string; tone: string; pulse?: boolean }> = {
		running: { label: 'Online', tone: 'border-success/30 bg-success/10 text-success', pulse: true },
		starting: { label: 'Starting', tone: 'border-warning/30 bg-warning/10 text-warning', pulse: true },
		inconsistent: { label: 'Needs attention', tone: 'border-warning/30 bg-warning/10 text-warning' }
	};
	let current = $derived(meta[state] ?? { label: 'Offline', tone: 'border-border bg-muted text-muted-foreground' });
</script>

<Badge variant="outline" class={current.tone} data-state={state}>
	<span class={cn('size-1.5 rounded-full bg-current', current.pulse && 'animate-status-pulse')} aria-hidden="true"></span>
	{current.label}
</Badge>
