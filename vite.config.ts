import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, type Plugin } from 'vite';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

function exposeWebsocketHook(): Plugin {
	return {
		name: 'worldweaver-sveltekit-websocket-hook',
		writeBundle() {
			const path = '.svelte-kit/output/server/chunks/internal2.js';
			if (!existsSync(path)) return;
			let source = readFileSync(path, 'utf8');
			const destructuring =
				'({handle, handleFetch, handleError, handleValidationError, init} = await import("../entries/hooks.server.js"));';
			const replacement =
				'({handle, handleFetch, handleError, handleValidationError, init, websocket} = await import("../entries/hooks.server.js"));';
			if (!source.includes(destructuring)) return;
			source = source.replace(destructuring, replacement).replace('\tlet init;\n', '\tlet init;\n\tlet websocket;\n');
			source = source.replace('\t\tinit,\n\t\treroute,', '\t\tinit,\n\t\twebsocket,\n\t\treroute,');
			writeFileSync(path, source);
		}
	};
}

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit(),
		exposeWebsocketHook()
	],
	ssr: {
		external: ['bun:sqlite', 'bun-pty', 'bun:ffi']
	}
});
