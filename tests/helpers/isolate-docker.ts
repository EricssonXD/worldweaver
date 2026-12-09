// Preloaded by bunfig.toml for every `bun test` run. Default suites must never
// reach the host Docker daemon (it may run live shards); every child process
// inherits this. Opt in to the real daemon only via RUN_DOCKER_TESTS=1.
export const ISOLATED_DOCKER_HOST = 'unix:///tmp/ww-no-docker.sock';

if (process.env.RUN_DOCKER_TESTS !== '1') {
	process.env.DOCKER_HOST = ISOLATED_DOCKER_HOST;

	// Bun.spawn/spawnSync without `env` use the startup environment, not the
	// mutated process.env, so default them to process.env explicitly.
	const bun = Bun as any;
	for (const name of ['spawn', 'spawnSync'] as const) {
		const original = bun[name];
		bun[name] = (cmd: any, options?: any) =>
			Array.isArray(cmd)
				? original(cmd, { ...options, env: options?.env ?? process.env })
				: original({ ...cmd, env: cmd.env ?? process.env });
	}
}
