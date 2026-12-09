import type { ActionResult } from '@sveltejs/kit';

export type FeedbackOptions = {
	/** Toast after a successful action; a function can derive the copy from the action data. */
	success?: string | ((data: Record<string, unknown> | undefined) => string | undefined);
	/** Fallback error copy, or `false` when the page already shows errors inline. */
	error?: string | false;
};

export type Feedback = { kind: 'success' | 'error'; message: string };

/** Decide which toast (if any) a form action result deserves. */
export function resultFeedback(result: ActionResult, options: FeedbackOptions = {}): Feedback | null {
	// Redirects are successful actions too (e.g. delete → list), so they share the success copy.
	if (result.type === 'success' || result.type === 'redirect') {
		const data = result.type === 'success' ? result.data : undefined;
		const message = typeof options.success === 'function' ? options.success(data) : options.success;
		return message ? { kind: 'success', message } : null;
	}
	if (options.error === false) return null;
	const raw = result.type === 'failure' ? result.data?.message : (result.error as { message?: unknown } | undefined)?.message;
	const message = typeof raw === 'string' && raw ? raw : (options.error ?? 'Something went wrong. Try again.');
	return { kind: 'error', message };
}
