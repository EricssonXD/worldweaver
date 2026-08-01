import { createMinecraftDriver } from './minecraft-shared';

/** Vanilla Minecraft server (via itzg/minecraft-server with TYPE=VANILLA). */
export const VanillaDriver = createMinecraftDriver({
	id: 'minecraft.vanilla',
	displayName: 'Minecraft Vanilla',
	description: 'Vanilla Minecraft server',
	serverType: 'VANILLA'
});
