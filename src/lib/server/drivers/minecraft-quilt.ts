import { createMinecraftDriver } from './minecraft-shared';

/** Minecraft Quilt server (via itzg/minecraft-server with TYPE=QUILT). */
export const QuiltDriver = createMinecraftDriver({
	id: 'minecraft.quilt',
	displayName: 'Minecraft Quilt',
	description: 'Quilt Minecraft server',
	serverType: 'QUILT'
});
