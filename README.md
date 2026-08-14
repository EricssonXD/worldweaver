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

Run these commands from the directory containing the downloaded Compose file:

```sh
docker compose pull
docker compose up -d
```

To roll back, edit `compose.yaml` and replace `:latest` with an immutable
release tag such as `:v0.1.0`, then run `docker compose up -d`.

The SQLite database, shard files, and backups remain in the selected data root.
The default bind is `127.0.0.1`; exposing the UI beyond localhost is an explicit
operator decision and should use appropriate HTTPS/authenticated access. For
multiple browser URLs, keep `WORLDWEAVER_ORIGIN` as the canonical URL and set
`WORLDWEAVER_ORIGINS` to a comma-separated list of allowed origins, for example:

```dotenv
WORLDWEAVER_ORIGIN=https://worldweaver.example.com
WORLDWEAVER_ORIGINS=https://worldweaver.example.com,https://worldweaver.internal
```

Requests from an origin outside that list receive a clear configuration error.

### LAN HTTPS access

For browser access from a LAN IP, enable the optional HTTPS gateway. For
`192.168.50.7`, set these values in `.env`:

```dotenv
COMPOSE_PROFILES=https
WORLDWEAVER_HTTPS_HOST=192.168.50.7
WORLDWEAVER_HTTPS_BIND=192.168.50.7
WORLDWEAVER_ORIGIN=https://192.168.50.7:25555
WORLDWEAVER_ORIGINS=https://192.168.50.7:25555
```

Start the HTTPS profile with `docker compose --profile https up -d`, then open
<https://192.168.50.7:25555>. The application creates a persistent self-signed
certificate with the configured IP in its Subject Alternative Name; a browser
certificate warning is expected and can be accepted for a trusted LAN. This
provides encrypted transport but does not authenticate the server against an
active man-in-the-middle. Install/trust the certificate through a managed local
CA when that protection is required.

The application upstream remains HTTP at `http://127.0.0.1:25555` and the HTTPS
gateway binds the server LAN IP on that same host port. Set
`WORLDWEAVER_HTTPS_BIND` to the server LAN IP, not `0.0.0.0`, so both bindings
can coexist. Do not set `WORLDWEAVER_BIND=0.0.0.0` unless you intentionally
accept a separate cleartext management endpoint. After accepting the
certificate, confirm the browser has the required secure context with:

```js
window.isSecureContext
!!window.crypto?.subtle
```

The release installer downloads the HTTPS gateway configuration for later use.
After the first login, the same values can be edited under **Settings → LAN HTTPS
access**. Saving validates the exact origins, writes the deployment configuration,
and recreates the Worldweaver Compose services; the current browser session may
briefly reconnect.

## Development

```sh
bun install --frozen-lockfile
bun run dev
```

Development is HTTP-only at <http://localhost:25555>; `https://localhost:25555` is not valid because that port does not speak TLS. The LAN HTTPS settings require the production Compose deployment and are served at the server LAN IP on port 25555, for example <https://192.168.50.7:25555>.

For a local production image from a source checkout:

```sh
./setup.sh
bun run docker:prod:build
```

The local production scripts use `compose.local.yaml` as a build override.
Development Docker uses the separate `compose.dev.yaml` composition:

```sh
./setup.sh
bun run docker:dev
```

Do not merge the development and production Compose files.

## Release operations

Publish releases with `vMAJOR.MINOR.PATCH` tags, for example `v0.1.0`. The
release workflow builds `Dockerfile`, publishes the version tag and `latest` to
GHCR, attests image provenance, and uploads `compose.yaml`, `nginx.https.conf`,
and `install.sh` to the GitHub Release.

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
