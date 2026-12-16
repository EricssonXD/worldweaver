# Worldweaver

Worldweaver is a Docker-based game server manager.

## Production install

Prerequisites: Linux, Docker Engine with the Compose plugin, `curl`, and access
to `/var/run/docker.sock`. The manager uses that socket to create and control
child game-server containers, so the host and operators must trust the image.

Run this from the directory where you want the Compose file and installation
configuration stored:

```sh
curl -fsSL https://github.com/EricssonXD/worldweaver/releases/latest/download/install.sh | sh
```

The installer asks where to store Worldweaver data. Press Enter to use `.`
(the current directory). It downloads `compose.yaml`, writes `.env`, and starts
Worldweaver detached. The selected directory is used as both the host data root
and the container root so generated child Compose bind mounts remain valid.

Open <http://localhost:25555> and complete the first-run setup. The default
image is:

```text
ghcr.io/ericssonxd/worldweaver:latest
```

Run the installer from a dedicated directory. It backs up an existing `.env`
before replacing it. The data root must be an absolute, dedicated directory;
do not select `/`, `/etc`, `/var`, `/home`, `/root`, `/dev`, `/proc`, or `/sys`.

## Upgrade and rollback

Run `./run.sh` from the directory containing the downloaded Compose files. It
keeps the active HTTP/HTTPS Compose topology, validates it before startup, and
forces recreation when HTTPS is enabled.

To roll back, edit `compose.yaml` and replace `:latest` with an immutable
release tag such as `:v0.1.0`, then run `./run.sh`.

The SQLite database, shard files, and backups remain in the selected data root.
By default Worldweaver serves plain HTTP on port 25555 on all interfaces, so it
opens at whatever address you type (`http://localhost:25555`,
`http://<lan-ip>:25555`, `http://myhost.lan:25555`) with no extra config.
Plain HTTP sends passwords and session cookies unencrypted, and Worldweaver
controls Docker, so a session is root-equivalent on the host: use it only on
trusted networks. To allow only this machine, set `WORLDWEAVER_BIND=127.0.0.1` in
`.env` and run `./run.sh`. For anything else, enable HTTPS (below) with a
trusted certificate (for example your own domain with Let's Encrypt, such as
DuckDNS with a DNS-01 challenge) placed at `state/tls/server.crt` and
`state/tls/server.key` under the data root.

Requests whose `Origin` matches the address the browser used are always
allowed. To also allow other (cross-origin) browser URLs, keep
`WORLDWEAVER_ORIGIN` as the canonical URL and set `WORLDWEAVER_ORIGINS` to a
comma-separated list of allowed origins, for example:

```dotenv
WORLDWEAVER_ORIGIN=https://worldweaver.example.com
WORLDWEAVER_ORIGINS=https://worldweaver.example.com,https://worldweaver.internal
```

Cross-origin requests from an origin outside that list receive a clear configuration error.

### LAN HTTPS access

For Cockpit-style access on every IPv4 host interface, enable the HTTPS
Compose profile and list each browser origin exactly. IPv6 behavior is
unchanged and wildcard reachability does not create browser trust:

```dotenv
COMPOSE_PROFILES=https
WORLDWEAVER_HTTPS_HOST=192.168.50.7
WORLDWEAVER_HTTPS_BIND=0.0.0.0 # compatibility value; the listener is fixed
WORLDWEAVER_ORIGIN=https://192.168.50.7:25555
WORLDWEAVER_ORIGINS=https://192.168.50.7:25555,https://192.168.50.8:25555
```

The HTTPS override publishes only `0.0.0.0:25555` through Nginx and removes
the application's host-published cleartext port. Start it with:

```sh
docker compose -f compose.yaml -f compose.https.yaml --profile https config --quiet
docker compose -f compose.yaml -f compose.https.yaml --profile https up -d
```

Open `https://<any-listed-lan-ip>:25555`. The persistent self-signed
certificate uses `WORLDWEAVER_HTTPS_HOST` as its identity, so another IP may
show a warning or name mismatch. Verify its fingerprint out of band before
entering credentials, or install a trusted certificate from a managed local
CA. Encryption after accepting a warning is not authenticated server identity.
Because wildcard binding covers every host interface, apply a host/Docker
firewall policy for the intended trusted LAN; Worldweaver does not change
firewall rules. After accepting the certificate, confirm the browser has the
required secure context with:

```js
window.isSecureContext
!!window.crypto?.subtle
```

To roll back, remove `https` from `COMPOSE_PROFILES` and run `./run.sh`; this
force-recreates the app with the base Compose file, restores loopback-only HTTP
at `http://localhost:25555`, and keeps application/TLS data.

The release installer downloads the HTTPS gateway and override files for later
use. After the first login, the same values can be edited under **Settings → LAN
HTTPS access**. Saving validates the exact origins, writes the deployment
configuration, and recreates the Worldweaver Compose services; the current
browser session may briefly reconnect.

## Add extra mods to a managed pack

Start an exact Modrinth or CurseForge pack release once to install it, then stop
it. In the shard's **Settings → Mods**, select **Add mod**. Upload a trusted
`.jar` (up to 15 MiB), or search Modrinth or CurseForge and choose an exact
release compatible with the installed Minecraft version and loader. CurseForge
search requires a configured CurseForge API key; only files the provider makes
available for download are listed. CurseForge does not confirm server support;
check the mod’s documentation before adding it.

Extra mods are separate from pack mods and included in shard backups. Back up
your world and install any dependencies yourself. Start the shard to load new
mods. Remove all extra mods before updating the pack; verified runtime copies
are cleared on removal while the shard is stopped. Duplicate-ID checks skip
descriptors in existing JARs larger than 64 MiB, but filename checks still apply.

## Development

```sh
bun install --frozen-lockfile
bun run dev
```

Direct `bun run dev` (or `make dev`) serves HTTPS at <https://localhost:5173>; Docker development serves HTTPS at <https://localhost:25555> through the same Nginx WebSocket proxy used by production. A self-signed certificate warning is expected; the Docker development certificate is persisted under the configured data root. To test from another LAN interface, set `WORLDWEAVER_DEV_HTTPS_HOST`, `WORLDWEAVER_DEV_ORIGIN`, and `WORLDWEAVER_DEV_ORIGINS` in `.env` before starting. The LAN HTTPS Settings page still requires a production Compose deployment.

For a local production image from a source checkout:

```sh
./setup.sh
bun run docker:prod:build
```

The local production scripts use `compose.local.yaml` as a build override and
include `compose.https.yaml` automatically when `COMPOSE_PROFILES=https`.
Development Docker uses the separate `compose.dev.yaml` composition:

```sh
./setup.sh
bun run docker:dev
```

Open `https://localhost:25555`; do not use the production Compose files for
this flow. The development gateway also forwards terminal WebSocket upgrades.

## Release operations

Run `make release patch` for a patch release, or `scripts/release.sh
[patch|minor|major|X.Y.Z]` for other versions, from a clean, pushed `main` to
check, tag, and publish a release (the workflow below then publishes the image).
These commands publish a GitHub Release; they are not dry runs.

Publish releases with `vMAJOR.MINOR.PATCH` tags, for example `v0.1.0`. The
release workflow builds `Dockerfile`, publishes the version tag and `latest` to
GHCR, attests image provenance, and uploads `compose.yaml`, `compose.https.yaml`,
`nginx.https.conf`, and `install.sh` to the GitHub Release.

The first published package is private by default. Before announcing the
installer:

1. Confirm the `worldweaver` GHCR package is linked to this repository.
2. Change the package visibility to **Public**.
3. Verify an unauthenticated `docker pull ghcr.io/ericssonxd/worldweaver:latest`.
4. Run the installer from a clean directory and verify `/health`.

The Docker socket and host data mount are privileged administrative boundaries,
not isolation boundaries.

## Import an existing Fabric world

See [`docs/operations/importing-worlds.md`](docs/operations/importing-worlds.md) for source preparation, archive rules, resumable transfer, and recovery.
