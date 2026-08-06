# Worldweaver server-directory permission contract

Worldweaver, the host user, and child game containers use the same numeric UID
and GID. `setup.sh` detects the host user's UID/GID and the Docker socket GID,
then writes them to `.env`.

## Start production

```sh
./setup.sh
docker compose -f compose.yaml -f compose.local.yaml up --build -d
```

## Start development

```sh
./setup.sh
docker compose -f compose.dev.yaml up --build
```

Do not merge `compose.dev.yaml` with `compose.yaml`.

## Generated server directories

Worldweaver must create every server below (under `WORLDWEAVER_ROOT`,
`/srv/worldweaver` by default):

```text
$WORLDWEAVER_ROOT/servers/<game>/<server-id>/
```

The manager runs as `WORLDWEAVER_UID:WORLDWEAVER_GID` with umask `0002`, so
new files are group-writable. The permissions service repairs existing
root-owned files and applies the setgid bit to directories.

The Compose bind source and target must be the same absolute path. Child
Compose projects then use that same host-valid path for their bind mounts. Child
images that expose UID/GID, PUID/PGID, or equivalent settings must receive the
values from `.env`.

For `itzg/minecraft-server`, set `UID` and `GID`, but do not force Compose's
`user:` setting and do not remove the capabilities its init process needs to
prepare `/data`.
