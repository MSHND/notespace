#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
cat archive.b64.[0-9][0-9] | base64 --decode > "$tmp"
echo "4706a0a877f5ead4cb87db2d12dd5328a425ae72f416326620e6c0037dd0a3ff  $tmp" | sha256sum -c --quiet
mkdir -p compiled
tar --extract --gzip --file "$tmp" --directory compiled --no-same-owner --no-same-permissions
(cd compiled && sha256sum -c --quiet SHA256SUMS)
(cd compiled/rehearsal && npm ci --no-audit --no-fund)
