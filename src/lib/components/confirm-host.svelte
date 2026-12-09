<script lang="ts">
	import * as AlertDialog from '$lib/components/ui/alert-dialog';
	import { confirmState, settleConfirm } from '$lib/client/confirm.svelte';

	let request = $derived(confirmState.request);
</script>

<AlertDialog.Root open={request !== null} onOpenChange={(open) => { if (!open) settleConfirm(false); }}>
	<AlertDialog.Content>
		<AlertDialog.Header>
			<AlertDialog.Title>{request?.title}</AlertDialog.Title>
			{#if request?.description}<AlertDialog.Description>{request.description}</AlertDialog.Description>{/if}
		</AlertDialog.Header>
		<AlertDialog.Footer>
			<AlertDialog.Cancel>Cancel</AlertDialog.Cancel>
			<AlertDialog.Action variant={request?.destructive ? 'destructive' : 'default'} onclick={() => settleConfirm(true)}>
				{request?.confirmLabel ?? 'Continue'}
			</AlertDialog.Action>
		</AlertDialog.Footer>
	</AlertDialog.Content>
</AlertDialog.Root>
