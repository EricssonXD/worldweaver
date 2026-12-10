#!/usr/bin/env sh
set -eu

cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
umask 077

COMPOSE_FILE=${COMPOSE_FILE:-compose.yaml}
RELEASE_URL=${WORLDWEAVER_RELEASE_URL:-https://github.com/EricssonXD/worldweaver/releases/latest/download/compose.yaml}
HTTPS_COMPOSE_URL=${WORLDWEAVER_HTTPS_COMPOSE_URL:-https://github.com/EricssonXD/worldweaver/releases/latest/download/compose.https.yaml}
HTTPS_CONFIG_URL=${WORLDWEAVER_HTTPS_CONFIG_URL:-https://github.com/EricssonXD/worldweaver/releases/latest/download/nginx.https.conf}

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
WORLDWEAVER_ORIGINS=${WORLDWEAVER_ORIGINS:-$WORLDWEAVER_ORIGIN}

https_enabled=0
case ",${COMPOSE_PROFILES:-}," in
  *,https,*)
    https_enabled=1
    [ -n "${WORLDWEAVER_HTTPS_HOST:-}" ] || fail "WORLDWEAVER_HTTPS_HOST is required when COMPOSE_PROFILES includes https"
    case "$WORLDWEAVER_ORIGIN" in https://*) ;; *) fail "WORLDWEAVER_ORIGIN must use https when COMPOSE_PROFILES includes https" ;; esac
    ;;
  *)
    case "$WORLDWEAVER_ORIGIN,$WORLDWEAVER_ORIGINS" in
      *https://*) WORLDWEAVER_ORIGIN=http://localhost:25555; WORLDWEAVER_ORIGINS=http://localhost:25555 ;;
    esac
    WORLDWEAVER_BIND=${WORLDWEAVER_BIND:-0.0.0.0}
    ;;
esac
export WORLDWEAVER_BIND WORLDWEAVER_ORIGIN WORLDWEAVER_ORIGINS

compose_tmp=$(mktemp "${TMPDIR:-/tmp}/worldweaver-compose.XXXXXX")
https_compose_file="$(dirname "$COMPOSE_FILE")/compose.https.yaml"
https_config_file="$(dirname "$COMPOSE_FILE")/nginx.https.conf"
https_compose_tmp=$(mktemp "${TMPDIR:-/tmp}/worldweaver-https-compose.XXXXXX")
trap 'rm -f "$compose_tmp" "$https_compose_tmp"' EXIT

compose() {
  if [ "$https_enabled" -eq 1 ]; then
    docker compose -f "$COMPOSE_FILE" -f "$https_compose_file" --profile https "$@"
  else
    docker compose -f "$COMPOSE_FILE" "$@"
  fi
}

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

if [ "$https_enabled" -eq 1 ]; then
  curl -fsSL "$HTTPS_COMPOSE_URL" -o "$https_compose_tmp" || fail "could not download compose.https.yaml"
  mv "$https_compose_tmp" "$https_compose_file"
  [ -s "$https_config_file" ] || curl -fsSL "$HTTPS_CONFIG_URL" -o "$https_config_file" || fail "could not download nginx.https.conf"
  [ -s "$https_compose_file" ] || fail "compose.https.yaml is empty"
fi

if [ "$https_enabled" -eq 1 ]; then
  compose config --quiet || fail "HTTPS mode requires a Docker Compose plugin with !reset merge support"
else
  compose config --quiet || fail "Invalid Worldweaver Compose configuration"
fi

running_container=$(compose ps -q worldweaver 2>/dev/null || true)
running_image_id=''
if [ -n "$running_container" ]; then
  running_image_id=$(docker inspect -f '{{.Image}}' "$running_container" 2>/dev/null || true)
fi

compose pull

image_name=$(compose config \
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

if [ "$https_enabled" -eq 1 ]; then
  # Topology changes must recreate the app so a stale cleartext port cannot survive.
  compose up -d --force-recreate
elif [ -n "$use_no_recreate" ]; then
  compose up -d --no-recreate
else
  compose up -d
fi

container_status() {
  compose exec -T worldweaver bun -e "fetch('http://127.0.0.1:3000$1').then((response) => console.log(response.status)).catch(() => process.exit(1))" 2>/dev/null
}

# Readiness stays inside the Compose network; it does not trust a user-controlled
# URL or a self-signed browser certificate.
status=''
i=0
while [ "$i" -lt 30 ]; do
  status=$(container_status /health || true)
  [ "$status" = "200" ] && break
  i=$((i + 1))
  sleep 1
done
[ "$status" = "200" ] || fail "Worldweaver did not become healthy"

# 200 means no owner; 403 means setup is complete.
status=''
i=0
while [ "$i" -lt 30 ]; do
  status=$(container_status /setup || true)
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
