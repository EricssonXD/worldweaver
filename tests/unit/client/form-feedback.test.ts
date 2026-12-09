import { describe, expect, test } from 'bun:test';
import { resultFeedback } from '../../../src/lib/client/form-feedback';

describe('resultFeedback', () => {
	test('success toasts only when a message is configured', () => {
		expect(resultFeedback({ type: 'success', status: 200 })).toBeNull();
		expect(resultFeedback({ type: 'success', status: 200 }, { success: 'Saved' })).toEqual({ kind: 'success', message: 'Saved' });
		expect(
			resultFeedback({ type: 'success', status: 200, data: { restarted: true } }, { success: (data) => (data?.restarted ? 'Restarted' : undefined) })
		).toEqual({ kind: 'success', message: 'Restarted' });
	});

	test('failure prefers the server message, then the fallback', () => {
		expect(resultFeedback({ type: 'failure', status: 400, data: { message: 'Port in use' } })).toEqual({ kind: 'error', message: 'Port in use' });
		expect(resultFeedback({ type: 'failure', status: 400 }, { error: 'Could not save' })).toEqual({ kind: 'error', message: 'Could not save' });
		expect(resultFeedback({ type: 'error', error: new Error('boom') })).toEqual({ kind: 'error', message: 'boom' });
	});

	test('error toasts can be disabled; redirects count as success', () => {
		expect(resultFeedback({ type: 'failure', status: 400, data: { message: 'x' } }, { error: false })).toBeNull();
		expect(resultFeedback({ type: 'redirect', status: 303, location: '/' })).toBeNull();
		expect(resultFeedback({ type: 'redirect', status: 303, location: '/' }, { success: 'Deleted' })).toEqual({ kind: 'success', message: 'Deleted' });
	});
});
