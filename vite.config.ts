import tailwindcss from "@tailwindcss/vite";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig, type Plugin } from "vite";
import { execFileSync } from "node:child_process";
import { dirname } from "node:path";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

function initializeDevelopmentTerminalSocket(): Plugin {
  return {
    name: "worldweaver-development-terminal-socket",
    // Awaited so the socket is attached before the first request can reach SvelteKit instead.
    async configureServer(server) {
      if (process.env.NODE_ENV !== "development" || !server.httpServer) return;
      await server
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

const devOrigin = process.env.WORLDWEAVER_ORIGIN ?? process.env.ORIGIN ??
  (process.env.NODE_ENV === "development" ? `https://localhost:${process.env.PORT ?? "5173"}` : undefined);
const hmrClientPort = devOrigin
  ? Number(new URL(devOrigin).port) || undefined
  : undefined;
const hmrProtocol = devOrigin?.startsWith("https:") ? "wss" : undefined;

function developmentHttpsOptions(): { key: Buffer; cert: Buffer } | undefined {
  if (process.env.NODE_ENV !== "development" || process.env.WORLDWEAVER_DEV_BEHIND_HTTPS_PROXY === "1") return undefined;

  const host = process.env.WORLDWEAVER_DEV_HTTPS_HOST ?? new URL(devOrigin!).hostname;
  if (!/^[A-Za-z0-9.-]+$/.test(host)) throw new Error("WORLDWEAVER_DEV_HTTPS_HOST must be a hostname or IPv4 address");
  const keyPath = process.env.WORLDWEAVER_DEV_HTTPS_KEY ?? ".dev/tls/dev-server.key";
  const certPath = process.env.WORLDWEAVER_DEV_HTTPS_CERT ?? ".dev/tls/dev-server.crt";
  const markerPath = `${dirname(certPath)}/dev-host`;
  mkdirSync(dirname(keyPath), { recursive: true });
  mkdirSync(dirname(certPath), { recursive: true });

  if (!existsSync(keyPath) || !existsSync(certPath) || !existsSync(markerPath) || readFileSync(markerPath, "utf8").trim() !== host) {
    const keyTemp = `${keyPath}.tmp`;
    const certTemp = `${certPath}.tmp`;
    rmSync(keyTemp, { force: true });
    rmSync(certTemp, { force: true });
    const san = /^[0-9.]+$/.test(host) ? `IP:${host}` : `DNS:${host}`;
    execFileSync("openssl", [
      "req", "-x509", "-nodes", "-newkey", "rsa:2048", "-days", "825",
      "-keyout", keyTemp, "-out", certTemp, "-subj", `/CN=${host}`, "-addext", `subjectAltName=${san}`
    ], { stdio: "ignore" });
    renameSync(keyTemp, keyPath);
    renameSync(certTemp, certPath);
    chmodSync(keyPath, 0o600);
    writeFileSync(markerPath, host);
  }

  return { key: readFileSync(keyPath), cert: readFileSync(certPath) };
}

const devHttps = developmentHttpsOptions();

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
    https: devHttps,
    watch: {
      // Ignore SvelteKit output and build artifacts to prevent rebuild loops
      ignored: ["**/.svelte-kit/**", "**/build/**"],
    },
    hmr: {
      // Keep the HMR server on the internal port; Docker needs the browser to
      // connect through the published host port instead.
      port: Number(process.env.PORT) || 5173,
      ...(hmrClientPort ? { clientPort: hmrClientPort } : {}),
      ...(hmrProtocol ? { protocol: hmrProtocol } : {}),
    },
  },
  ssr: {
    external: ["bun:sqlite", "bun:ffi"],
    noExternal: ["@socket.io/bun-engine"],
  },
});
