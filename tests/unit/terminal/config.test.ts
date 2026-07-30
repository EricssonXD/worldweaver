import { afterEach, describe, expect, it } from 'bun:test';
import { getTerminalTransport, isPtyTerminalEnabled } from '../../../src/lib/server/terminal/config';

const originalTransport = process.env.WORLDWEAVER_TERMINAL_TRANSPORT;

afterEach(() => {
	if (originalTransport === undefined) delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
	else process.env.WORLDWEAVER_TERMINAL_TRANSPORT = originalTransport;
});

describe('terminal transport flag', () => {
	it('defaults to PTY mode', () => {
		delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
		expect(getTerminalTransport()).toBe('pty');
		expect(isPtyTerminalEnabled()).toBe(true);
	});

	it('keeps the legacy terminal when explicitly requested', () => {
		process.env.WORLDWEAVER_TERMINAL_TRANSPORT = 'legacy';
		expect(getTerminalTransport()).toBe('legacy');
		expect(isPtyTerminalEnabled()).toBe(false);
	});
});
