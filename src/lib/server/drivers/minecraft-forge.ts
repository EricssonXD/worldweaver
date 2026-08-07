import { createMinecraftDriver } from './minecraft-shared';

/** Minecraft Forge server (via itzg/minecraft-server with TYPE=FORGE). */
export const ForgeDriver = createMinecraftDriver({
	id: 'minecraft.forge',
	displayName: 'Minecraft Forge',
	description: 'Forge Minecraft server',
	serverType: 'FORGE'
});
