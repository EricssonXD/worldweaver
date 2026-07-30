import type { TerminalTransport } from './config';

export interface RconCommandResult {
	stdout: string;
	stderr: string;
}

export interface TerminalCommandResult {
	accepted: boolean;
	output: string;
}

export async function dispatchTerminalCommand(
	transport: TerminalTransport,
	command: string,
	sendPty: (input: string) => boolean,
	executeRcon: () => Promise<RconCommandResult>
): Promise<TerminalCommandResult> {
	if (transport === 'pty') {
		return sendPty(`${command}\n`)
			? { accepted: true, output: '' }
			: { accepted: false, output: '' };
	}

	const result = await executeRcon();
	return { accepted: true, output: result.stdout || result.stderr };
}
