# Importing an existing Fabric world

Worldweaver imports a stopped Fabric server into a **new** shard. It never
replaces an existing shard and owns the target shard's manifest, Compose file,
environment, secrets, ports, and runtime settings.

## Prepare the source

1. Stop the Fabric server.
2. Run `save-all flush` before creating the archive.
3. Create a `.tar.zst`, `.tar`, or `.zip` archive.
4. Include a supported world layout (below).
5. Do not include runtime files, secrets, mods, libraries, logs, crash reports,
   Compose files, or Worldweaver-owned artifacts.

### Supported layouts and detection order

The archive may use the existing canonical envelope or a server-style layout:

- **Canonical:** an explicit top-level `data/` containing `world/` and optional
  `world_nether/`, `world_the_end/`, `config/`, `defaultconfigs/`, `kubejs/`,
  `ops.json`, or `whitelist.json`.
- **Worlds container:** `worlds/` directly at the archive root, or under a
  wrapper such as `server/worlds/`. It may contain direct world markers or named
  roots such as `world/`, `world_nether/`, and `world_the_end`.
- **World-root layout:** a supported world root under a server directory, with
  recognized world data such as `level.dat`, `region`, `playerdata`, `data`,
  `DIM-1`, `DIM1`, or `session.lock`.
- **Launcher-marked layout:** one regular `.sh` filename in the candidate server
  root or its bounded launcher subtree, alongside a supported world layout.
  The filename is evidence only; script contents are never read, sourced, or
  executed.
- **Markerless layout:** one or more bounded archive-relative prefixes that
  contain recognized world data can be chosen manually.

Root detection is deterministic:

1. A unique valid `server.properties` root is selected first.
2. If no valid properties root exists, a unique valid `.sh` launcher root is
   selected.
3. Multiple valid roots, or markerless archives with safe candidates, show an
   interactive root chooser to the authenticated browser owner.
4. Zero safe candidates, malformed/unsafe archives, checksum failures, disk
   failures, and resource-limit failures remain hard failures. They are never
   made selectable.

A selected legacy layout is normalized into the same `data/` tree as a
canonical archive. The selected root is stored against the staged archive
digest, survives reloads and worker restarts, and is reused during final apply.
Worldweaver never accepts a host filesystem path from the chooser.

## Files that are excluded

The following are detection evidence or runtime material, not imported data:

- `server.properties`, `.sh` launcher files, and `eula.txt`
- mods, JARs, libraries, logs, crash reports, and generated runtime files
- `.env`, Compose files, secrets, and Worldweaver manifests

The target shard's runtime, manifest, Compose configuration, environment,
ports, and secrets always come from the reviewed target configuration. Source
runtime configuration is not copied into the target.

The selected target must be an exact, authoritative Fabric Modrinth
project/version. Direct arbitrary Fabric runtime synthesis is not supported.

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

  Use HTTPS except for local development. The CLI creates the archive from the
  explicit source directory and sends only the allowlisted data roots. Root
  selection itself remains a browser-owner action in v1.

For Cockpit-like LAN access without installing a client certificate, enable the
HTTPS Compose profile with `WORLDWEAVER_HTTPS_HOST` and
`WORLDWEAVER_HTTPS_BIND` set to the server LAN IP. Open
`https://<server-ip>:25555`; localhost:25555 remains the app's HTTP upstream.
The application generates a persistent self-signed certificate with that IP in
its Subject Alternative Name. The browser may show a certificate warning;
accepting it enables the secure context but does not provide trusted server
identity against an active man-in-the-middle. Install/trust the certificate
through a managed local CA for that stronger guarantee. After login, the host,
bind address, canonical origin, and exact allowlist can also be edited under
**Settings → LAN HTTPS access**; applying changes recreates the Compose services.

## Review and apply

Verification reports the archive size, dimensions, include set, and unverified
suggestions. Edit the shard values, confirm the include set, then confirm
**Create shard and import**. Worldweaver creates the compatible shard first and
applies only its normalized `data/` tree.

When a chooser appears, select exactly one archive-relative root. No option is
preselected. Choosing a root starts one fenced re-verification; repeated
submissions of the same choice are idempotent. Review and final confirmation
remain unavailable until the selected layout produces an inventory.

Leave the target stopped for `applied_unverified`, or select start to require a
TCP readiness check against the published host port. Existing shard data and
Worldweaver-owned files are not overwritten.

## Recovery and expiry

A `root_selection_required` session means the archive passed bounded safety
checks but needs a layout choice. Its staging file and reservation are retained
until selection, cancellation, expiry, or terminal cleanup. The browser page
stops polling while the chooser is open and offers **Choose another archive**
(which cancels the old session first) and **Cancel import**.

A `preflight_failed` session is different: it is a hard verification failure.
The page shows a safe reason such as **No supported world folder was found**,
archive verification failure, forbidden content, or insufficient disk space. It
never displays an indefinite “Waiting for archive verification…” state. Choose
another archive or cancel the session; there is no unbounded retry loop.

Expired sessions cannot be selected. Interrupted transfer/apply/rollback
sessions remain visible with finite recovery guidance, and
`manual_recovery_required` must be resolved before retrying. A failed readiness
check leaves imported data in place, marks the import `applied_unverified`, and
tells the operator to inspect server logs. A failed data swap enters rollback;
if rollback cannot be proven safe, recovery paths are retained. Do not delete
retained recovery directories manually until the session has been resolved.

Plan for the compressed archive, expanded data, and a retained rollback copy to
coexist. The staged archive is rechecked for regular-file type, size, and digest
before verification and before target mutation.
