import { describe, expect, it } from 'bun:test';
import { dispatchTerminalCommand } from '../../../src/lib/server/terminal/command';

describe('dispatchTerminalCommand', () => {
	it('writes textbox commands to PTY without invoking RCON', async () => {
		let input = '';
		let rconCalled = false;
		const result = await dispatchTerminalCommand(
			'pty',
			'help',
			(value) => {
				input = value;
				return true;
			},
			async () => {
				rconCalled = true;
				return { stdout: 'rcon', stderr: '' };
			}
		);

		expect(result).toEqual({ accepted: true, output: '' });
		expect(input).toBe('help\n');
		expect(rconCalled).toBe(false);
	});

	it('uses RCON only in legacy mode', async () => {
		let ptyCalled = false;
		const result = await dispatchTerminalCommand(
			'legacy',
			'help',
			() => {
				ptyCalled = true;
				return true;
			},
			async () => ({ stdout: 'rcon output', stderr: '' })
		);

		expect(result).toEqual({ accepted: true, output: 'rcon output' });
		expect(ptyCalled).toBe(false);
	});

	it('does not fall back to RCON when PTY is unavailable', async () => {
		let rconCalled = false;
		const result = await dispatchTerminalCommand(
			'pty',
			'help',
			() => false,
			async () => {
				rconCalled = true;
				return { stdout: '', stderr: '' };
			}
		);

		expect(result).toEqual({ accepted: false, output: '' });
		expect(rconCalled).toBe(false);
	});
});
