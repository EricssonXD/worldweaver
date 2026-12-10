#!/usr/bin/env sh
set -eu

RELEASE_BASE_URL="${WORLDWEAVER_RELEASE_BASE_URL:-https://github.com/EricssonXD/worldweaver/releases/latest/download}"
RELEASE_URL="${WORLDWEAVER_RELEASE_URL:-$RELEASE_BASE_URL/compose.yaml}"
HTTPS_CONFIG_URL="${WORLDWEAVER_HTTPS_CONFIG_URL:-$RELEASE_BASE_URL/nginx.https.conf}"
HTTPS_COMPOSE_URL="${WORLDWEAVER_HTTPS_COMPOSE_URL:-$RELEASE_BASE_URL/compose.https.yaml}"
INSTALL_DIR=$PWD

read_existing_env() {
  sed -n "s/^$1=//p" "$INSTALL_DIR/.env" | tail -n 1 | sed 's/^"//; s/"$//'
}

if [ -f "$INSTALL_DIR/.env" ]; then
  [ "${WORLDWEAVER_HOST_ROOT+x}" ] || WORLDWEAVER_HOST_ROOT=$(read_existing_env WORLDWEAVER_HOST_ROOT)
  [ "${WORLDWEAVER_BIND+x}" ] || WORLDWEAVER_BIND=$(read_existing_env WORLDWEAVER_BIND)
  [ "${WORLDWEAVER_ORIGIN+x}" ] || WORLDWEAVER_ORIGIN=$(read_existing_env WORLDWEAVER_ORIGIN)
  [ "${WORLDWEAVER_ORIGINS+x}" ] || WORLDWEAVER_ORIGINS=$(read_existing_env WORLDWEAVER_ORIGINS)
  [ "${COMPOSE_PROFILES+x}" ] || COMPOSE_PROFILES=$(read_existing_env COMPOSE_PROFILES)
  [ "${WORLDWEAVER_HTTPS_HOST+x}" ] || WORLDWEAVER_HTTPS_HOST=$(read_existing_env WORLDWEAVER_HTTPS_HOST)
  [ "${WORLDWEAVER_HTTPS_BIND+x}" ] || WORLDWEAVER_HTTPS_BIND=$(read_existing_env WORLDWEAVER_HTTPS_BIND)
  [ "${TZ+x}" ] || TZ=$(read_existing_env TZ)
fi

fail() {
  echo "Error: $*" >&2
  exit 1
}

command -v curl >/dev/null 2>&1 || fail "curl is required"
command -v docker >/dev/null 2>&1 || fail "Docker is required"
docker compose version >/dev/null 2>&1 || fail "Docker Compose is required"
[ -S /var/run/docker.sock ] || fail "/var/run/docker.sock was not found"

if [ -n "${WORLDWEAVER_HOST_ROOT:-}" ]; then
  root_input=$WORLDWEAVER_HOST_ROOT
elif [ -r /dev/tty ]; then
  printf 'Worldweaver data root [.]: ' >&2
  IFS= read -r root_input </dev/tty || root_input=.
else
  root_input=.
fi
root_input=${root_input:-.}

case "$root_input" in
  /*) root=$root_input ;;
  *) root="$INSTALL_DIR/$root_input" ;;
esac

mkdir -p "$root"
root=$(CDPATH= cd -P "$root" && pwd)

case "$root" in
  /|/etc|/etc/*|/var|/var/*|/home|/root|/dev|/dev/*|/proc|/proc/*|/sys|/sys/*)
    fail "WORLDWEAVER_HOST_ROOT is unsafe: $root"
    ;;
esac

uid=${WORLDWEAVER_UID:-$(id -u)}
gid=${WORLDWEAVER_GID:-$(id -g)}
docker_gid=$(stat -c '%g' /var/run/docker.sock 2>/dev/null) || fail "GNU stat is required to read the Docker socket group"

compose_file="$INSTALL_DIR/compose.yaml"
tmp_file="$compose_file.tmp.$$"
https_config="$INSTALL_DIR/nginx.https.conf"
https_config_tmp="$https_config.tmp.$$"
https_compose="$INSTALL_DIR/compose.https.yaml"
https_compose_tmp="$https_compose.tmp.$$"
trap 'rm -f "$tmp_file" "$https_config_tmp" "$https_compose_tmp"' EXIT
curl -fsSL "$RELEASE_URL" -o "$tmp_file"
mv "$tmp_file" "$compose_file"

curl -fsSL "$HTTPS_CONFIG_URL" -o "$https_config_tmp"
mv "$https_config_tmp" "$https_config"

curl -fsSL "$HTTPS_COMPOSE_URL" -o "$https_compose_tmp"
mv "$https_compose_tmp" "$https_compose"

# The manager runs inside a container that can see the data root, not the
# directory where the installer was launched. Keep deployment files there too
# so in-app updates and HTTPS settings work when those roots differ.
if [ "$root" != "$INSTALL_DIR" ]; then
  cp "$compose_file" "$root/compose.yaml"
  cp "$https_config" "$root/nginx.https.conf"
  cp "$https_compose" "$root/compose.https.yaml"
fi

case ",${COMPOSE_PROFILES:-}," in
  *,https,*)
    [ -n "${WORLDWEAVER_HTTPS_HOST:-}" ] || fail "WORLDWEAVER_HTTPS_HOST is required when COMPOSE_PROFILES includes https"
    worldweaver_origin="${WORLDWEAVER_ORIGIN:-https://$WORLDWEAVER_HTTPS_HOST:25555}"
    case "$worldweaver_origin" in
      https://*) ;;
      *) fail "WORLDWEAVER_ORIGIN must use https when COMPOSE_PROFILES includes https" ;;
    esac
    worldweaver_origins="${WORLDWEAVER_ORIGINS:-$worldweaver_origin}"
    worldweaver_bind=127.0.0.1
    ;;
  *)
    worldweaver_origin="${WORLDWEAVER_ORIGIN:-http://localhost:25555}"
    worldweaver_origins="${WORLDWEAVER_ORIGINS:-$worldweaver_origin}"
    worldweaver_bind="${WORLDWEAVER_BIND:-0.0.0.0}"
    ;;
esac

if [ -f "$INSTALL_DIR/.env" ]; then
  backup="$INSTALL_DIR/.env.worldweaver-backup.$(date +%s)"
  cp "$INSTALL_DIR/.env" "$backup"
  printf 'Backed up existing .env to %s\n' "$backup"
fi

cat > "$INSTALL_DIR/.env" <<EOF_ENV
WORLDWEAVER_UID=$uid
WORLDWEAVER_GID=$gid
DOCKER_GID=$docker_gid
WORLDWEAVER_HOST_ROOT="$root"
WORLDWEAVER_BIND=$worldweaver_bind
WORLDWEAVER_ORIGIN=$worldweaver_origin
WORLDWEAVER_ORIGINS=$worldweaver_origins
COMPOSE_PROFILES=${COMPOSE_PROFILES:-}
WORLDWEAVER_HTTPS_HOST=${WORLDWEAVER_HTTPS_HOST:-}
WORLDWEAVER_HTTPS_BIND=${WORLDWEAVER_HTTPS_BIND:-0.0.0.0}
TZ=${TZ:-UTC}
EOF_ENV

case ",${COMPOSE_PROFILES:-}," in
  *,https,*)
    docker compose --env-file "$INSTALL_DIR/.env" -f "$compose_file" -f "$https_compose" --profile https config --quiet || fail "HTTPS mode requires a Docker Compose plugin with !reset merge support"
    docker compose --env-file "$INSTALL_DIR/.env" -f "$compose_file" -f "$https_compose" --profile https up -d
    ;;
  *)
    docker compose --env-file "$INSTALL_DIR/.env" -f "$compose_file" config --quiet || fail "Invalid Worldweaver Compose configuration"
    docker compose --env-file "$INSTALL_DIR/.env" -f "$compose_file" up -d
    ;;
esac

printf '\nWorldweaver is running in %s\n' "$INSTALL_DIR"
printf 'Data root: %s\n' "$root"
case ",${COMPOSE_PROFILES:-}," in
  *,https,*) printf 'Open: https://%s:25555\n' "$WORLDWEAVER_HTTPS_HOST" ;;
  *)
    printf 'Open: http://localhost:25555\n'
    lan_ip=$(hostname -I 2>/dev/null | awk '{print $1}')
    if [ "$worldweaver_bind" = 0.0.0.0 ] && [ -n "$lan_ip" ]; then
      printf 'From other machines on your network: http://%s:25555\n' "$lan_ip"
    fi
    ;;
esac
