import { WorldweaverError } from '$lib/server/core/errors';
import type { ShardDeploymentSpec } from '$lib/server/core/deployment';
import { validateImageReference } from '$lib/server/core/policies/validation';

export function validateDeploymentSpec(spec: ShardDeploymentSpec): void {
	if (!validateImageReference(spec.image)) {
		throw new WorldweaverError('COMPOSE_POLICY_VIOLATION', `Invalid image reference: ${spec.image}`);
	}

	if (!spec.resources.memoryMb || spec.resources.memoryMb < 64) {
		throw new WorldweaverError('COMPOSE_POLICY_VIOLATION', 'Memory limit is required and must be at least 64 MB');
	}

	if (!spec.resources.cpuLimit || spec.resources.cpuLimit < 1) {
		throw new WorldweaverError('COMPOSE_POLICY_VIOLATION', 'CPU limit is required and must be at least 1');
	}

	if (!spec.resources.pidsLimit || spec.resources.pidsLimit < 32) {
		throw new WorldweaverError('COMPOSE_POLICY_VIOLATION', 'PIDs limit is required and must be at least 32');
	}

	if (!spec.containerDataPath || !spec.containerDataPath.startsWith('/')) {
		throw new WorldweaverError('COMPOSE_POLICY_VIOLATION', 'Container data path must be an absolute path');
	}

	if (!spec.ports || spec.ports.length === 0) {
		throw new WorldweaverError('COMPOSE_POLICY_VIOLATION', 'At least one port mapping is required');
	}

	for (const port of spec.ports) {
		if (port.hostPort < 1 || port.hostPort > 65535) {
			throw new WorldweaverError('COMPOSE_POLICY_VIOLATION', `Invalid host port: ${port.hostPort}`);
		}
		if (port.containerPort < 1 || port.containerPort > 65535) {
			throw new WorldweaverError('COMPOSE_POLICY_VIOLATION', `Invalid container port: ${port.containerPort}`);
		}
	}

	if (spec.stopGracePeriodSeconds < 1 || spec.stopGracePeriodSeconds > 300) {
		throw new WorldweaverError('COMPOSE_POLICY_VIOLATION', 'Stop grace period must be between 1 and 300 seconds');
	}
}
