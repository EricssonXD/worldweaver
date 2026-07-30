import { afterEach, describe, expect, it } from 'bun:test';
import { getTerminalTransport, isPtyTerminalEnabled, isTerminalSocketEnabled } from '../../../src/lib/server/terminal/config';

const originalTransport = process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
const originalNodeEnv = process.env.NODE_ENV;

afterEach(() => {
	if (originalTransport === undefined) delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
	else process.env.WORLDWEAVER_TERMINAL_TRANSPORT = originalTransport;
	if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
	else process.env.NODE_ENV = originalNodeEnv;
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

	it('defaults to PTY in development but uses the dev Socket.IO adapter', () => {
		process.env.NODE_ENV = 'development';
		delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
		expect(getTerminalTransport()).toBe('pty');
		expect(isTerminalSocketEnabled()).toBe(false);
	});

	it('enables the Bun Socket.IO adapter outside development', () => {
		process.env.NODE_ENV = 'production';
		delete process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
		expect(isTerminalSocketEnabled()).toBe(true);
	});
});
