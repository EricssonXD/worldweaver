#!/usr/bin/env sh
set -eu

RELEASE_URL="${WORLDWEAVER_RELEASE_URL:-https://github.com/EricssonXD/worldweaver/releases/latest/download/compose.yaml}"
INSTALL_DIR=$PWD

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
trap 'rm -f "$tmp_file"' EXIT
curl -fsSL "$RELEASE_URL" -o "$tmp_file"
mv "$tmp_file" "$compose_file"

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
WORLDWEAVER_BIND=${WORLDWEAVER_BIND:-127.0.0.1}
WORLDWEAVER_ORIGIN=${WORLDWEAVER_ORIGIN:-http://localhost:25555}
WORLDWEAVER_ORIGINS=${WORLDWEAVER_ORIGINS:-${WORLDWEAVER_ORIGIN:-http://localhost:25555}}
TZ=${TZ:-UTC}
EOF_ENV

docker compose --env-file "$INSTALL_DIR/.env" -f "$compose_file" up -d

printf '\nWorldweaver is running in %s\n' "$INSTALL_DIR"
printf 'Data root: %s\n' "$root"
printf 'Open: http://localhost:25555\n'
