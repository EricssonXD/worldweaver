export type TerminalTransport = 'legacy' | 'pty';

/**
 * PTY is the default transport. Set WORLDWEAVER_TERMINAL_TRANSPORT=legacy only
 * when RCON is explicitly required for an existing deployment.
 */
export function getTerminalTransport(): TerminalTransport {
	return process.env.WORLDWEAVER_TERMINAL_TRANSPORT === 'legacy' ? 'legacy' : 'pty';
}

export function isPtyTerminalEnabled(): boolean {
	return getTerminalTransport() === 'pty';
}

export function isTerminalSocketEnabled(): boolean {
	const isDevelopment = import.meta.env?.DEV === true || globalThis.process?.env?.NODE_ENV === 'development';
	return isPtyTerminalEnabled() && !isDevelopment;
}
