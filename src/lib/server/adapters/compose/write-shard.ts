import { join } from 'node:path';
import type { ShardManifestV1 } from '$lib/server/core/shard';
import type { ServerDriver } from '$lib/server/contracts/server-driver';
import type { ShardDeploymentSpec } from '$lib/server/core/deployment';
import { writeTextAtomic } from '$lib/server/adapters/filesystem/atomic';
import { renderCompose } from './render';
import { assertExtraModsReady } from '$lib/server/adapters/filesystem/extra-mods';

export function writeComposeEnvironment(shardRoot: string, spec: ShardDeploymentSpec, autoRestart: boolean): void {
	const envLines = Object.entries(spec.environment).map(([k, v]) => `${k}=${v}`);
	envLines.push(`WORLDWEAVER_RESTART_POLICY=${autoRestart ? 'unless-stopped' : 'no'}`);
	writeTextAtomic(join(shardRoot, '.env'), envLines.join('\n') + '\n', 0o600);
}

export function generateCompose(shardRoot: string, manifest: ShardManifestV1, driver: ServerDriver): void {
	assertExtraModsReady(join(shardRoot, 'data'), manifest);
	const spec = driver.createDeployment(manifest, { rconPassword: crypto.randomUUID() });
	const composeYaml = renderCompose({ manifest, spec, workspacePath: shardRoot, dataPath: join(shardRoot, 'data'), envFilePath: join(shardRoot, '.env') });
	writeTextAtomic(join(shardRoot, 'compose.yaml'), composeYaml);
	writeComposeEnvironment(shardRoot, spec, manifest.runtime.autoRestart === true);
}
