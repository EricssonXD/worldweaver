import tailwindcss from "@tailwindcss/vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig, type Plugin } from "vite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

function initializeDevelopmentTerminalSocket(): Plugin {
  return {
    name: "worldweaver-development-terminal-socket",
    configureServer(server) {
      if (process.env.NODE_ENV !== "development" || !server.httpServer) return;
      void server
        .ssrLoadModule("/src/lib/server/terminal/socket.ts")
        .then(({ initializeDevelopmentTerminalSocket: initialize }) =>
          initialize(server.httpServer!),
        )
        .catch((error) =>
          server.config.logger.error(
            `[terminal.socket] development initialization failed: ${error}`,
          ),
        );
    },
  };
}

const hmrClientPort = process.env.WORLDWEAVER_ORIGIN
  ? Number(new URL(process.env.WORLDWEAVER_ORIGIN).port) || undefined
  : undefined;

function exposeWebsocketHook(): Plugin {
  return {
    name: "worldweaver-sveltekit-websocket-hook",
    writeBundle() {
      const path = ".svelte-kit/output/server/chunks/internal2.js";
      if (!existsSync(path)) return;
      let source = readFileSync(path, "utf8");
      const destructuring =
        '({handle, handleFetch, handleError, handleValidationError, init} = await import("../entries/hooks.server.js"));';
      const replacement =
        '({handle, handleFetch, handleError, handleValidationError, init, websocket} = await import("../entries/hooks.server.js"));';
      if (!source.includes(destructuring)) return;
      source = source
        .replace(destructuring, replacement)
        .replace("\tlet init;\n", "\tlet init;\n\tlet websocket;\n");
      source = source.replace(
        "\t\tinit,\n\t\treroute,",
        "\t\tinit,\n\t\twebsocket,\n\t\treroute,",
      );
      writeFileSync(path, source);
    },
  };
}

export default defineConfig({
  plugins: [
    tailwindcss(),
    initializeDevelopmentTerminalSocket(),
    sveltekit(),
    exposeWebsocketHook(),
  ],
  server: {
    host: "0.0.0.0",
    watch: {
      // Ignore SvelteKit output and build artifacts to prevent rebuild loops
      ignored: ["**/.svelte-kit/**", "**/build/**"],
    },
    hmr: {
      // Keep the HMR server on the internal port; Docker needs the browser to
      // connect through the published host port instead.
      port: Number(process.env.PORT) || 5173,
      ...(hmrClientPort ? { clientPort: hmrClientPort } : {}),
    },
  },
  ssr: {
    external: ["bun:sqlite", "bun:ffi"],
    noExternal: ["@socket.io/bun-engine"],
  },
});
