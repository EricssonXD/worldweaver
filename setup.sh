#!/usr/bin/env sh
set -eu

WW_UID="${WORLDWEAVER_UID:-$(id -u)}"
WW_GID="${WORLDWEAVER_GID:-$(id -g)}"
WW_ROOT="${WORLDWEAVER_HOST_ROOT:-/srv/worldweaver}"

if [ ! -S /var/run/docker.sock ]; then
  echo "Error: /var/run/docker.sock was not found." >&2
  exit 1
fi

DOCKER_SOCKET_GID="$(stat -c '%g' /var/run/docker.sock)"

cat > .env <<EOF_ENV
WORLDWEAVER_UID=${WW_UID}
WORLDWEAVER_GID=${WW_GID}
DOCKER_GID=${DOCKER_SOCKET_GID}
WORLDWEAVER_HOST_ROOT=${WW_ROOT}
WORLDWEAVER_BIND=${WORLDWEAVER_BIND:-127.0.0.1}
WORLDWEAVER_ORIGIN=${WORLDWEAVER_ORIGIN:-http://localhost:25555}
TZ=${TZ:-Asia/Singapore}
WORLDWEAVER_IMAGE=${WORLDWEAVER_IMAGE:-worldweaver:0.1.0}
EOF_ENV

# Docker Compose can create the directory through the permissions service. This
# host-side setup gives the current user immediate access before Compose starts.
if [ ! -d "$WW_ROOT" ]; then
  sudo mkdir -p "$WW_ROOT"
fi

sudo chown -R "$WW_UID:$WW_GID" "$WW_ROOT"
sudo chmod -R u+rwX,g+rwX,o-rwx "$WW_ROOT"
sudo find "$WW_ROOT" -type d -exec chmod g+s {} +

printf 'Created .env with WORLDWEAVER_UID=%s, WORLDWEAVER_GID=%s, DOCKER_GID=%s\n' \
  "$WW_UID" "$WW_GID" "$DOCKER_SOCKET_GID"
printf 'Prepared %s\n' "$WW_ROOT"
