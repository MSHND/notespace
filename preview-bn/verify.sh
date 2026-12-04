#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
dest="${1:?extraction destination required}"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
cat archive.b64.[0-9][0-9] | base64 -d > "$tmp"
echo "3ac67a231a90035dfddf47df6b534f56f573d5ea77edcc598268fa78526bcfc4  $tmp" | sha256sum -c --quiet
mkdir -- "$dest"
tar --extract --gzip --file "$tmp" --directory "$dest" --no-same-owner --no-same-permissions
(cd "$dest"; echo '3f4195e94ff9b9b3c5a12eeb51cdfa654131c644e4d61bb81e7ce1b6c5f71c6e  SHA256SUMS' | sha256sum -c --quiet; sha256sum -c --quiet SHA256SUMS)
