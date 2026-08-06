#!/usr/bin/env sh
set -eu

cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
umask 077

COMPOSE_FILE=${COMPOSE_FILE:-compose.yaml}
RELEASE_URL=${WORLDWEAVER_RELEASE_URL:-https://github.com/EricssonXD/worldweaver/releases/latest/download/compose.yaml}

fail() {
  echo "Error: $*" >&2
  exit 1
}

confirm() {
  [ -r /dev/tty ] || return 1
  printf '%s [y/N] ' "$1" >&2
  read -r answer </dev/tty || return 1
  case "$answer" in
    y|Y|yes|YES) return 0 ;;
    *) return 1 ;;
  esac
}

command -v curl >/dev/null 2>&1 || fail "curl is required"
command -v docker >/dev/null 2>&1 || fail "Docker is required"
docker compose version >/dev/null 2>&1 || fail "Docker Compose is required"

# setup.sh/install.sh write a shell-compatible .env.
if [ -f .env ]; then
  # shellcheck disable=SC1091
  . ./.env
fi

WORLDWEAVER_HOST_ROOT=${WORLDWEAVER_HOST_ROOT:-/srv/worldweaver}
WORLDWEAVER_ORIGIN=${WORLDWEAVER_ORIGIN:-http://localhost:25555}

compose_tmp=$(mktemp "${TMPDIR:-/tmp}/worldweaver-compose.XXXXXX")
trap 'rm -f "$compose_tmp"' EXIT

if [ -f "$COMPOSE_FILE" ]; then
  if curl -fsSL "$RELEASE_URL" -o "$compose_tmp"; then
    if ! cmp -s "$COMPOSE_FILE" "$compose_tmp"; then
      if confirm "A newer compose.yaml is available. Update it?"; then
        mv "$compose_tmp" "$COMPOSE_FILE"
        echo "Updated $COMPOSE_FILE"
      else
        echo "Keeping the current $COMPOSE_FILE"
      fi
    fi
  else
    echo "Warning: could not check for a newer compose.yaml" >&2
  fi
else
  curl -fsSL "$RELEASE_URL" -o "$COMPOSE_FILE" || fail "could not download $COMPOSE_FILE"
  echo "Downloaded $COMPOSE_FILE"
fi

running_container=$(docker compose -f "$COMPOSE_FILE" ps -q worldweaver 2>/dev/null || true)
running_image_id=''
if [ -n "$running_container" ]; then
  running_image_id=$(docker inspect -f '{{.Image}}' "$running_container" 2>/dev/null || true)
fi

docker compose -f "$COMPOSE_FILE" pull

image_name=$(docker compose -f "$COMPOSE_FILE" config \
  | awk '/^  worldweaver:$/ { in_service=1; next } in_service && /^  [^ ]/ { exit } in_service && /^    image:/ { print $2; exit }')
local_image_id=''
if [ -n "$image_name" ]; then
  local_image_id=$(docker image inspect "$image_name" --format '{{.Id}}' 2>/dev/null || true)
fi

use_no_recreate=''
if [ -n "$running_image_id" ] && [ -n "$local_image_id" ] && [ "$running_image_id" != "$local_image_id" ]; then
  if confirm "A newer Worldweaver image is available. Update it?"; then
    echo "Updating the Worldweaver image"
  else
    use_no_recreate='--no-recreate'
    echo "Keeping the running Worldweaver image"
  fi
fi

if [ -n "$use_no_recreate" ]; then
  docker compose -f "$COMPOSE_FILE" up -d --no-recreate
else
  docker compose -f "$COMPOSE_FILE" up -d
fi

# Wait until the public setup route is ready. 200 means no owner; 403 means done.
status=''
i=0
while [ "$i" -lt 30 ]; do
  status=$(curl -sS -o /dev/null -w '%{http_code}' "$WORLDWEAVER_ORIGIN/setup" 2>/dev/null || true)
  case "$status" in
    200|403) break ;;
  esac
  i=$((i + 1))
  sleep 1
done

case "$status" in
  403)
    echo "Worldweaver is running. Owner account already exists."
    ;;
  200)
    command -v od >/dev/null 2>&1 || fail "od is required to generate a setup token"
    command -v sha256sum >/dev/null 2>&1 || fail "sha256sum is required to generate a setup token"

    token=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
    token_hash=$(printf '%s' "$token" | sha256sum | awk '{print $1}')
    mkdir -p "$WORLDWEAVER_HOST_ROOT/secrets"
    printf '%s\n' "$token_hash" > "$WORLDWEAVER_HOST_ROOT/secrets/setup-token.sha256"
    chmod 600 "$WORLDWEAVER_HOST_ROOT/secrets/setup-token.sha256"

    echo "No owner account found."
    echo "Setup token: $token"
    echo "Setup URL: ${WORLDWEAVER_ORIGIN%/}/setup?token=$token"
    ;;
  *)
    fail "Worldweaver did not become ready at $WORLDWEAVER_ORIGIN/setup"
    ;;
esac
