#!/usr/bin/env sh
set -eu

[ -f .env ] && . ./.env
compose_files='-f compose.yaml -f compose.local.yaml'
case ",${COMPOSE_PROFILES:-}," in
  *,https,*)
    [ -f compose.https.yaml ] || { echo 'Error: compose.https.yaml is required for HTTPS mode' >&2; exit 1; }
    compose_files="$compose_files -f compose.https.yaml --profile https"
    ;;
esac

# Files are fixed paths; keep the command simple and pass extra Compose args through.
docker compose $compose_files config --quiet || {
  echo 'Error: invalid production Compose configuration' >&2
  exit 1
}
exec docker compose $compose_files up "$@"
