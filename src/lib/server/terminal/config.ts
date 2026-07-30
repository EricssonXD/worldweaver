export type TerminalTransport = 'legacy' | 'pty';

/**
 * Socket.IO + PTY is the active transport. Set WORLDWEAVER_TERMINAL_TRANSPORT=legacy
 * to keep the previous SSE/RCON terminal while migrating existing containers.
 */
export function getTerminalTransport(): TerminalTransport {
	const requested = process.env.WORLDWEAVER_TERMINAL_TRANSPORT;
	if (Reflect.get(process.env, 'NODE_ENV') === 'development' && requested !== 'pty') return 'legacy';
	return requested === 'legacy' ? 'legacy' : 'pty';
}

export function isPtyTerminalEnabled(): boolean {
	return getTerminalTransport() === 'pty';
}
