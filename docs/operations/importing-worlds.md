# Importing an existing Fabric world

Worldweaver imports a stopped Fabric server into a **new** shard. It never replaces an existing shard and owns the target shard's manifest, Compose file, environment, secrets, ports, and runtime settings.

## Prepare the source

1. Stop the Fabric server.
2. Run `save-all flush` before creating the archive.
3. Create a `.tar.zst`, `.tar`, or `.zip` archive with an explicit `data/` directory root.
4. Include only `world/`, `world_nether/`, `world_the_end/`, and optionally `config/`, `defaultconfigs/`, `kubejs/`, `ops.json`, and `whitelist.json`.
5. Do not include `server.properties`, `mods`, jars, libraries, logs, crash reports, `.env`, Compose files, secrets, or Worldweaver manifests.

The selected target must be an exact, authoritative Fabric Modrinth project/version. Direct arbitrary Fabric runtime synthesis is not supported.

## Transfer modes

- **Same host:** place the prebuilt `.tar.zst`, `.tar`, or `.zip` archive in the service-owned `imports/` directory and choose it from `/imports`.
- **Browser:** choose a `.tar.zst`, `.tar`, or `.zip` archive in the import page. Uploads are resumable chunks; the capability is sent in an Authorization header and is never a URL parameter. For a LAN IP, use the optional HTTPS gateway and configure the exact HTTPS origin in `WORLDWEAVER_ORIGIN` and `WORLDWEAVER_ORIGINS`; HTTP LAN pages do not expose `crypto.subtle`.
- **Remote CLI:** create a remote import session in the web UI, then run:

  ```sh
  printf '%s' "$WORLDWEAVER_CAPABILITY" | bun scripts/worldweaver-import.ts \
    --server https://worldweaver.example \
    --session SESSION_ID \
    --source /srv/minecraft \
    --source-stopped
  ```

  Use HTTPS except for local development. The CLI creates the archive from the explicit source directory and sends only the allowlisted data roots.

For Cockpit-like LAN access without installing a client certificate, enable the
HTTPS Compose profile with `WORLDWEAVER_HTTPS_HOST` set to the server IP. The
application generates a persistent self-signed certificate with that IP in its
Subject Alternative Name. The browser may show a certificate warning;
accepting it enables the secure context but does not provide trusted server
identity against an active man-in-the-middle. Install/trust the certificate
through a managed local CA for that stronger guarantee. After login, the host,
bind address, canonical origin, and exact allowlist can also be edited under
**Settings → LAN HTTPS access**; applying changes recreates the Compose services.

## Review and apply

Verification reports the archive size, dimensions, include set, and unverified suggestions. Edit the shard values, confirm the include set, then confirm **Create shard and import**. Worldweaver creates the compatible shard first and applies only its `data/` tree.

Leave the target stopped for `applied_unverified`, or select start to require a TCP readiness check against the published host port. Existing shard data and Worldweaver-owned files are not overwritten.

## Disk and recovery

Plan for the compressed archive, expanded data, and a retained rollback copy to coexist. An import can be large even when the archive is compressed. A failed readiness or swap enters rollback; if rollback cannot be proven safe, the session is `manual_recovery_required` and recovery paths are retained. Do not delete retained recovery directories manually until the session has been resolved.

Expired transfer staging is cleaned only after startup classification. Interrupted transfers can resume; interrupted apply/rollback work remains visible for recovery.
