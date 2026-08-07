import { createMinecraftDriver } from './minecraft-shared';

/** Minecraft NeoForge server (via itzg/minecraft-server with TYPE=NEOFORGE). */
export const NeoForgeDriver = createMinecraftDriver({
	id: 'minecraft.neoforge',
	displayName: 'Minecraft NeoForge',
	description: 'NeoForge Minecraft server',
	serverType: 'NEOFORGE'
});
