#!/usr/bin/env sh
set -eu

read_existing_env() {
  sed -n "s/^$1=//p" .env | tail -n 1 | sed 's/^"//; s/"$//'
}

if [ -f .env ]; then
  [ "${WORLDWEAVER_HOST_ROOT+x}" ] || WORLDWEAVER_HOST_ROOT=$(read_existing_env WORLDWEAVER_HOST_ROOT)
  [ "${WORLDWEAVER_BIND+x}" ] || WORLDWEAVER_BIND=$(read_existing_env WORLDWEAVER_BIND)
  [ "${WORLDWEAVER_ORIGIN+x}" ] || WORLDWEAVER_ORIGIN=$(read_existing_env WORLDWEAVER_ORIGIN)
  [ "${WORLDWEAVER_ORIGINS+x}" ] || WORLDWEAVER_ORIGINS=$(read_existing_env WORLDWEAVER_ORIGINS)
  [ "${COMPOSE_PROFILES+x}" ] || COMPOSE_PROFILES=$(read_existing_env COMPOSE_PROFILES)
  [ "${WORLDWEAVER_HTTPS_HOST+x}" ] || WORLDWEAVER_HTTPS_HOST=$(read_existing_env WORLDWEAVER_HTTPS_HOST)
  [ "${WORLDWEAVER_HTTPS_BIND+x}" ] || WORLDWEAVER_HTTPS_BIND=$(read_existing_env WORLDWEAVER_HTTPS_BIND)
  [ "${TZ+x}" ] || TZ=$(read_existing_env TZ)
fi

WW_UID="${WORLDWEAVER_UID:-$(id -u)}"
WW_GID="${WORLDWEAVER_GID:-$(id -g)}"
WW_ROOT="${WORLDWEAVER_HOST_ROOT:-/srv/worldweaver}"

case "$WW_ROOT" in
  /*) ;;
  *) WW_ROOT="$PWD/$WW_ROOT" ;;
esac

if [ ! -S /var/run/docker.sock ]; then
  echo "Error: /var/run/docker.sock was not found." >&2
  exit 1
fi

DOCKER_SOCKET_GID="$(stat -c '%g' /var/run/docker.sock)"

if [ ! -d "$WW_ROOT" ]; then
  # Docker Compose can also create the directory through the permissions
  # service, but this gives the current user immediate access first.
  sudo mkdir -p "$WW_ROOT"
fi

WW_ROOT="$(cd -P "$WW_ROOT" && pwd)"

case "$WW_ROOT" in
  /|/etc|/etc/*|/var|/var/*|/home|/root|/dev|/dev/*|/proc|/proc/*|/sys|/sys/*)
    echo "Error: WORLDWEAVER_HOST_ROOT is unsafe: $WW_ROOT" >&2
    exit 1
    ;;
esac

# Local production/dev containers mount the data root, while Compose files
# remain in this checkout. Copy the deployment files into the mounted root so
# server-side settings and updates can find them.
if [ "$WW_ROOT" != "$PWD" ] && [ -f compose.yaml ]; then
  cp compose.yaml "$WW_ROOT/compose.yaml"
  [ -f compose.local.yaml ] && cp compose.local.yaml "$WW_ROOT/compose.local.yaml"
  [ -f nginx.https.conf ] && cp nginx.https.conf "$WW_ROOT/nginx.https.conf"
  [ -f compose.https.yaml ] && cp compose.https.yaml "$WW_ROOT/compose.https.yaml"
fi

sudo chown -R "$WW_UID:$WW_GID" "$WW_ROOT"
sudo chmod -R u+rwX,g+rwX,o-rwx "$WW_ROOT"
sudo find "$WW_ROOT" -type d -exec chmod g+s {} +

case ",${COMPOSE_PROFILES:-}," in
  *,https,*)
    [ -n "${WORLDWEAVER_HTTPS_HOST:-}" ] || { echo "Error: WORLDWEAVER_HTTPS_HOST is required when COMPOSE_PROFILES includes https." >&2; exit 1; }
    WORLDWEAVER_BIND=127.0.0.1
    WORLDWEAVER_ORIGIN=${WORLDWEAVER_ORIGIN:-https://${WORLDWEAVER_HTTPS_HOST}:25555}
    case "$WORLDWEAVER_ORIGIN" in https://*) ;; *) echo "Error: WORLDWEAVER_ORIGIN must use https when COMPOSE_PROFILES includes https." >&2; exit 1 ;; esac
    WORLDWEAVER_ORIGINS=${WORLDWEAVER_ORIGINS:-$WORLDWEAVER_ORIGIN}
    ;;
  *)
    WORLDWEAVER_ORIGIN=${WORLDWEAVER_ORIGIN:-http://localhost:25555}
    WORLDWEAVER_ORIGINS=${WORLDWEAVER_ORIGINS:-$WORLDWEAVER_ORIGIN}
    ;;
esac

cat > .env <<EOF_ENV
WORLDWEAVER_UID=${WW_UID}
WORLDWEAVER_GID=${WW_GID}
DOCKER_GID=${DOCKER_SOCKET_GID}
WORLDWEAVER_HOST_ROOT="${WW_ROOT}"
WORLDWEAVER_BIND=${WORLDWEAVER_BIND:-127.0.0.1}
WORLDWEAVER_ORIGIN=${WORLDWEAVER_ORIGIN}
WORLDWEAVER_ORIGINS=${WORLDWEAVER_ORIGINS}
COMPOSE_PROFILES=${COMPOSE_PROFILES:-}
WORLDWEAVER_HTTPS_HOST=${WORLDWEAVER_HTTPS_HOST:-}
WORLDWEAVER_HTTPS_BIND=${WORLDWEAVER_HTTPS_BIND:-0.0.0.0}
TZ=${TZ:-Asia/Singapore}
EOF_ENV

printf 'Created .env with WORLDWEAVER_UID=%s, WORLDWEAVER_GID=%s, DOCKER_GID=%s\n' \
  "$WW_UID" "$WW_GID" "$DOCKER_SOCKET_GID"
printf 'Prepared %s\n' "$WW_ROOT"
