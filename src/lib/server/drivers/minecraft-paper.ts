import { createMinecraftDriver } from './minecraft-shared';

/** Minecraft Paper server (via itzg/minecraft-server with TYPE=PAPER). */
export const PaperDriver = createMinecraftDriver({
	id: 'minecraft.paper',
	displayName: 'Minecraft Paper',
	description: 'Paper Minecraft server',
	serverType: 'PAPER'
});
