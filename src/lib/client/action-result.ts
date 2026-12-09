import type { ActionResult } from '@sveltejs/kit';

/**
 * Error message for a form-action result that did not succeed, or null on success.
 * `fail()` arrives as HTTP 200 with `type: 'failure'`, so `response.ok` cannot detect it.
 */
export function actionResultError(result: ActionResult, fallback: string): string | null {
	if (result.type === 'success') return null;
	if (result.type === 'failure') return (result.data as { message?: string } | undefined)?.message ?? fallback;
	if (result.type === 'error') return (result.error as { message?: string } | undefined)?.message ?? fallback;
	return fallback; // redirect: these file actions never redirect on success
}
