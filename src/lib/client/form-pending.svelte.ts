import type { SubmitFunction } from '@sveltejs/kit';
import { toast } from 'svelte-sonner';
import { resultFeedback, type FeedbackOptions } from './form-feedback';

/**
 * Tracks which enhanced form is in flight and toasts the outcome.
 * `pending.enhance('save', submit, { success: 'Saved' })` wraps an existing SubmitFunction.
 */
export class FormPending {
	current = $state<string | null>(null);

	is(key: string): boolean {
		return this.current === key;
	}

	enhance(key: string, submit?: SubmitFunction, options?: FeedbackOptions): SubmitFunction {
		return async (input) => {
			let cancelled = false;
			const after = await submit?.({ ...input, cancel: () => { cancelled = true; input.cancel(); } });
			if (cancelled) return;
			this.current = key;
			return async (event) => {
				try {
					if (typeof after === 'function') await after(event);
					else await event.update({ reset: false }); // keep typed input after a failure
				} finally {
					if (this.current === key) this.current = null;
				}
				const feedback = resultFeedback(event.result, options);
				if (feedback) toast[feedback.kind](feedback.message);
			};
		};
	}
}
