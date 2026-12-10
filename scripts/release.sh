#!/usr/bin/env sh
# Usage: scripts/release.sh [patch|minor|major|X.Y.Z]   (default: patch)
# Checks, tags the current main commit and publishes a GitHub Release; the release
# workflow then builds and pushes ghcr.io/ericssonxd/worldweaver:{vX.Y.Z,latest}.
set -eu
cd "$(dirname "$0")/.."

[ "$(git branch --show-current)" = main ] || { echo 'Error: releases come from main' >&2; exit 1; }
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo 'Error: working tree has uncommitted changes' >&2; exit 1; }
git fetch -q origin main --tags
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo 'Error: main is not in sync with origin/main (push or pull first)' >&2; exit 1; }

last=$(git tag --list 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | head -n1)
last=${last:-v0.0.0}
case "${1:-patch}" in
  [0-9]*.[0-9]*.[0-9]*) next=$1 ;;
  patch|minor|major)
    IFS=. read -r maj min pat <<EOT
${last#v}
EOT
    case "${1:-patch}" in
      major) next="$((maj + 1)).0.0" ;;
      minor) next="$maj.$((min + 1)).0" ;;
      *) next="$maj.$min.$((pat + 1))" ;;
    esac ;;
  *) echo "Usage: $0 [patch|minor|major|X.Y.Z]" >&2; exit 1 ;;
esac
tag="v$next"
git rev-parse -q --verify "refs/tags/$tag" >/dev/null && { echo "Error: $tag already exists" >&2; exit 1; }

echo "Releasing $tag (previous: $last)"
bun install --frozen-lockfile
bun run check
bun test
bun run build

gh release create "$tag" --target "$(git rev-parse HEAD)" --title "$tag" --generate-notes
echo "Published $tag. Watch the image build: gh run watch \$(gh run list --workflow='Publish release image' --limit 1 --json databaseId -q '.[0].databaseId')"
echo "Then click Update in the UI, or on the server: docker compose pull worldweaver && docker compose up -d worldweaver"
