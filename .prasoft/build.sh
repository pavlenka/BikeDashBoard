#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]]
test "$GITHUB_SHA" = "$(git rev-parse HEAD)"
export CI=1 PYTHONDONTWRITEBYTECODE=1 COPYFILE_DISABLE=1
out="$RUNNER_TEMP/prasoft.tar.gz"
test ! -e "$out"

# Pruebas sobre una copia limpia del commit seleccionado.
npm ci --no-fund --no-audit
DATABASE_PATH=:memory: npm run check

stage=$(mktemp -d "$RUNNER_TEMP/build.XXXXXXXX")
git archive --format=tar HEAD | tar -xf - -C "$stage"
cd "$stage"
docker build --platform linux/amd64 --label "org.opencontainers.image.revision=$GITHUB_SHA" -f Dockerfile -t "prasoft-cd/bike-web:$GITHUB_SHA" .
test "$(docker image inspect -f '{{.Os}}/{{.Architecture}}' "prasoft-cd/bike-web:$GITHUB_SHA")" = linux/amd64
docker image save "prasoft-cd/bike-web:$GITHUB_SHA" | gzip -1 > "$out"
test -s "$out"
gzip -t "$out"
bytes=$(wc -c < "$out")
test "$bytes" -le 805306368
printf "Commit %s verificado (%s bytes).\n" "$GITHUB_SHA" "$bytes" >> "$GITHUB_STEP_SUMMARY"
