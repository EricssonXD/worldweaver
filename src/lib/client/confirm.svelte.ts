export type ConfirmOptions = {
	title: string;
	description?: string;
	confirmLabel?: string;
	destructive?: boolean;
};

type Request = ConfirmOptions & { resolve: (ok: boolean) => void };

export const confirmState = $state<{ request: Request | null }>({ request: null });

/** Promise-based replacement for window.confirm(); rendered by <ConfirmHost /> in the root layout. */
export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
	confirmState.request?.resolve(false);
	return new Promise((resolve) => {
		confirmState.request = { ...options, resolve };
	});
}

export function settleConfirm(ok: boolean): void {
	const request = confirmState.request;
	confirmState.request = null;
	request?.resolve(ok);
}
