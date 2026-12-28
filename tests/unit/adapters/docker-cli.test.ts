import { describe, it, expect } from 'bun:test';

import {
	makeValidateComposeArgs,
	makePullArgs,
	makeUpArgs,
	makeStopArgs,
	makeDownArgs,
	makeInspectArgs,
	makeLogsArgs,
	makeExecArgs,
	makeKillArgs,
	makeUpdateRestartArgs,
	makeStatsArgs,
	makeListManagedArgs,
	makeRemoveContainerArgs,
	parseInspectOutput,
	parseStatsOutput,
	parseContainerListOutput
} from '../../../src/lib/server/adapters/runtime/docker-cli';

describe('Docker CLI argument construction', () => {
	describe('makeValidateComposeArgs', () => {
		it('builds docker compose config --quiet args', () => {
			const args = makeValidateComposeArgs('/shards/mc/world/compose.yaml', 'ww-abc');
			expect(args).toEqual([
				'compose',
				'--project-name', 'ww-abc',
				'--file', '/shards/mc/world/compose.yaml',
				'config', '--quiet'
			]);
		});
	});

	describe('makePullArgs', () => {
		it('builds docker compose pull args', () => {
			const args = makePullArgs('/shards/mc/world/compose.yaml', 'ww-abc');
			expect(args).toEqual([
				'compose',
				'--project-name', 'ww-abc',
				'--file', '/shards/mc/world/compose.yaml',
				'pull'
			]);
		});
	});

	describe('makeUpArgs', () => {
		it('builds docker compose up -d args', () => {
			const args = makeUpArgs('/shards/mc/world/compose.yaml', 'ww-abc');
			expect(args).toEqual([
				'compose',
				'--project-name', 'ww-abc',
				'--file', '/shards/mc/world/compose.yaml',
				'up', '-d'
			]);
		});
	});

	describe('makeStopArgs', () => {
		it('builds docker compose stop with timeout', () => {
			const args = makeStopArgs('/shards/mc/world/compose.yaml', 'ww-abc', 30);
			expect(args).toEqual([
				'compose',
				'--project-name', 'ww-abc',
				'--file', '/shards/mc/world/compose.yaml',
				'stop', '-t', '30'
			]);
		});
	});

	describe('makeDownArgs', () => {
		it('builds docker compose down args', () => {
			const args = makeDownArgs('/shards/mc/world/compose.yaml', 'ww-abc');
			expect(args).toEqual([
				'compose',
				'--project-name', 'ww-abc',
				'--file', '/shards/mc/world/compose.yaml',
				'down'
			]);
		});
	});

	describe('makeInspectArgs', () => {
		it('builds docker inspect args', () => {
			const args = makeInspectArgs('ww-abc-123');
			expect(args).toEqual(['inspect', 'ww-abc-123']);
		});
	});

	describe('makeLogsArgs', () => {
		it('builds docker logs --follow args with tail', () => {
			const args = makeLogsArgs('ww-abc-123');
			expect(args).toEqual(['logs', '--follow', '--tail', '200', 'ww-abc-123']);
		});

		it('reads retained logs without following a stopped container', () => {
			expect(makeLogsArgs('ww-abc-123', '50', undefined, false)).toEqual([
				'logs', '--tail', '50', 'ww-abc-123'
			]);
		});
	});

	it('limits logs to one run and exposes its start time', () => {
		expect(makeLogsArgs('c', '50', undefined, false, '2026-01-01T00:00:00Z')).toEqual(['logs', '--tail', '50', '--since', '2026-01-01T00:00:00Z', 'c']);
		expect(parseInspectOutput('[{"Name":"/c","State":{"Status":"running","StartedAt":"2026-01-01T00:00:00Z"}}]')?.startedAt).toBe('2026-01-01T00:00:00Z');
	});

	describe('makeExecArgs', () => {
		it('builds docker exec args preserving argv array', () => {
			const args = makeExecArgs('ww-abc-123', ['rcon-cli', 'say hello']);
			expect(args).toEqual(['exec', 'ww-abc-123', 'rcon-cli', 'say hello']);
		});

		it('preserves arguments with spaces as single elements', () => {
			const args = makeExecArgs('ww-abc-123', ['rcon-cli', 'list']);
			expect(args[2]).toBe('rcon-cli');
			expect(args[3]).toBe('list');
		});
	});

	describe('makeKillArgs', () => {
		it('builds docker kill SIGINT args', () => {
			expect(makeKillArgs('ww-abc-123', 'SIGINT')).toEqual([
				'kill', '--signal', 'SIGINT', 'ww-abc-123'
			]);
		});
	});

	describe('makeUpdateRestartArgs', () => {
		it('builds docker update restart policy args', () => {
			expect(makeUpdateRestartArgs('ww-abc-123', false)).toEqual(['update', '--restart=no', 'ww-abc-123']);
			expect(makeUpdateRestartArgs('ww-abc-123', true)).toEqual(['update', '--restart=unless-stopped', 'ww-abc-123']);
		});
	});

	describe('makeStatsArgs', () => {
		it('builds docker stats --no-stream args with JSON format', () => {
			const args = makeStatsArgs('ww-abc-123');
			expect(args).toEqual([
				'stats', '--no-stream',
				'--format', '{{json .}}',
				'ww-abc-123'
			]);
		});
	});

	describe('makeRemoveContainerArgs', () => {
		it('force-stops and removes exactly one container', () => {
			expect(makeRemoveContainerArgs('ww-orphan')).toEqual(['rm', '--force', 'ww-orphan']);
		});
	});

	describe('makeListManagedArgs', () => {
		it('builds docker ps with managed label filter', () => {
			const args = makeListManagedArgs();
			expect(args).toEqual([
				'ps', '-a',
				'--filter', 'label=worldweaver.managed=true',
				'--format', '{{json .}}'
			]);
		});
	});
});

describe('parseInspectOutput', () => {
	it('parses full inspect output into ContainerObservation', () => {
		const json = JSON.stringify([
			{
				Name: '/ww-abc-123',
				State: {
					Status: 'running',
					Running: true
				},
				Config: {
					Labels: {
						'worldweaver.managed': 'true',
						'worldweaver.shard-id': 'abc-123'
					}
				}
			}
		]);

		const result = parseInspectOutput(json);
		expect(result).not.toBeNull();
		expect(result!.containerName).toBe('ww-abc-123');
		expect(result!.state).toBe('running');
		expect(result!.labels['worldweaver.managed']).toBe('true');
	});

	it('parses exited state', () => {
		const json = JSON.stringify([
			{
				Name: '/ww-abc-123',
				State: {
					Status: 'exited',
					Running: false
				},
				Config: {
					Labels: {}
				}
			}
		]);

		const result = parseInspectOutput(json);
		expect(result).not.toBeNull();
		expect(result!.state).toBe('exited');
	});

	it('returns null for empty array output', () => {
		expect(parseInspectOutput('[]')).toBeNull();
	});

	it('returns null for "null" string from Docker', () => {
		expect(parseInspectOutput('null')).toBeNull();
	});

	it('returns null for non-array JSON', () => {
		expect(parseInspectOutput('{}')).toBeNull();
	});

	it('strips leading / from container name', () => {
		const json = JSON.stringify([
			{
				Name: '/ww-abc-999',
				State: { Status: 'running', Running: true },
				Config: { Labels: {} }
			}
		]);
		const result = parseInspectOutput(json);
		expect(result!.containerName).toBe('ww-abc-999');
	});

	it('maps Docker status strings to our state type', () => {
		const statuses = ['created', 'running', 'stopped', 'exited', 'paused'];
		for (const status of statuses) {
			const json = JSON.stringify([
				{
					Name: '/ww-test',
					State: { Status: status, Running: status === 'running' },
					Config: { Labels: {} }
				}
			]);
			const result = parseInspectOutput(json);
			expect(result!.state).toBe(status);
		}
	});

	it('defaults unknown status to stopped', () => {
		const json = JSON.stringify([
			{
				Name: '/ww-test',
				State: { Status: 'something-weird', Running: false },
				Config: { Labels: {} }
			}
		]);
		const result = parseInspectOutput(json);
		expect(result!.state).toBe('stopped');
	});
});

describe('parseStatsOutput', () => {
	it('parses CPU, memory from docker stats JSON', () => {
		const json = JSON.stringify({
			CPUPerc: '2.50%',
			MemUsage: '512.3MiB / 2GiB',
			MemPerc: '25.01%',
			Name: 'ww-abc-123'
		});

		const result = parseStatsOutput(json);
		expect(result).not.toBeNull();
		expect(result!.cpuPercent).toBeCloseTo(2.5, 1);
		expect(result!.memoryMb).toBeCloseTo(512.3, 1);
		expect(result!.memoryPercent).toBeCloseTo(25.01, 1);
	});

	it('handles KiB memory values', () => {
		const json = JSON.stringify({
			CPUPerc: '0.00%',
			MemUsage: '128KiB / 512MiB',
			MemPerc: '0.02%',
			Name: 'ww-test'
		});

		const result = parseStatsOutput(json);
		expect(result).not.toBeNull();
		expect(result!.memoryMb).toBeCloseTo(0.125, 1);
	});

	it('handles MiB memory values', () => {
		const json = JSON.stringify({
			CPUPerc: '10.00%',
			MemUsage: '256MiB / 1GiB',
			MemPerc: '25.00%',
			Name: 'ww-test'
		});

		const result = parseStatsOutput(json);
		expect(result).not.toBeNull();
		expect(result!.cpuPercent).toBe(10.0);
		expect(result!.memoryMb).toBe(256);
		expect(result!.memoryPercent).toBe(25.0);
	});

	it('handles GiB memory values', () => {
		const json = JSON.stringify({
			CPUPerc: '0.50%',
			MemUsage: '1.5GiB / 4GiB',
			MemPerc: '37.50%',
			Name: 'ww-test'
		});

		const result = parseStatsOutput(json);
		expect(result).not.toBeNull();
		expect(result!.memoryMb).toBeCloseTo(1536, 0);
	});

	it('handles B (bytes) memory values', () => {
		const json = JSON.stringify({
			CPUPerc: '0.00%',
			MemUsage: '1048576B / 1GiB',
			MemPerc: '0.10%',
			Name: 'ww-test'
		});

		const result = parseStatsOutput(json);
		expect(result).not.toBeNull();
		expect(result!.memoryMb).toBeCloseTo(1.0, 1);
	});

	it('returns null for empty stats', () => {
		expect(parseStatsOutput('')).toBeNull();
	});

	it('returns null when docker has no stats for a stopped container', () => {
		expect(parseStatsOutput('{"message":"No such container"}')).toBeNull();
	});
});

describe('parseContainerListOutput', () => {
	it('parses a single container JSON line from docker ps', () => {
		const line = JSON.stringify({
			ID: 'abc123',
			Names: 'ww-abc-123',
			Image: 'itzg/minecraft-server:latest',
			State: 'running',
			Status: 'Up 2 hours',
			Labels: 'worldweaver.managed=true,worldweaver.shard-id=abc-123'
		});

		const result = parseContainerListOutput(line + '\n');
		expect(result).toHaveLength(1);
		expect(result[0].containerName).toBe('ww-abc-123');
		expect(result[0].state).toBe('running');
		expect(result[0].labels['worldweaver.managed']).toBe('true');
		expect(result[0].labels['worldweaver.shard-id']).toBe('abc-123');
	});

	it('parses multiple container lines', () => {
		const c1 = JSON.stringify({
			ID: 'a1',
			Names: 'ww-one',
			Image: 'img:1',
			State: 'running',
			Status: 'Up',
			Labels: 'worldweaver.managed=true'
		});
		const c2 = JSON.stringify({
			ID: 'b2',
			Names: 'ww-two',
			Image: 'img:2',
			State: 'exited',
			Status: 'Exited 0',
			Labels: 'worldweaver.managed=true'
		});

		const result = parseContainerListOutput(c1 + '\n' + c2 + '\n');
		expect(result).toHaveLength(2);
	});

	it('returns empty array for empty output', () => {
		expect(parseContainerListOutput('')).toEqual([]);
	});

	it('ignores malformed lines', () => {
		const lines = JSON.stringify({ ID: 'good', Names: 'ww-g', Image: 'i', State: 'running', Status: 'Up', Labels: '' })
			+ '\nnot-json\n'
			+ JSON.stringify({ ID: 'good2', Names: 'ww-g2', Image: 'i', State: 'running', Status: 'Up', Labels: '' });
		const result = parseContainerListOutput(lines);
		expect(result).toHaveLength(2);
	});

	it('parses comma-separated labels string', () => {
		const line = JSON.stringify({
			ID: 'x',
			Names: 'ww-x',
			Image: 'i',
			State: 'running',
			Status: 'Up',
			Labels: 'worldweaver.managed=true,worldweaver.shard-type=minecraft.paper'
		});
		const result = parseContainerListOutput(line + '\n');
		expect(result[0].labels['worldweaver.shard-type']).toBe('minecraft.paper');
	});
});
