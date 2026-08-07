import { createMinecraftDriver } from './minecraft-shared';

/** Minecraft Fabric server (via itzg/minecraft-server with TYPE=FABRIC). */
export const FabricDriver = createMinecraftDriver({
	id: 'minecraft.fabric',
	displayName: 'Minecraft Fabric',
	description: 'Fabric Minecraft server',
	serverType: 'FABRIC'
});
