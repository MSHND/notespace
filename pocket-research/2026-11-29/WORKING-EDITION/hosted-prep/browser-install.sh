#!/usr/bin/env bash
# Witness-only build. Static preparation; provider native runtime remains unqualified.
set -euo pipefail
set +x
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/guard.sh" build
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]]
. /etc/os-release
[[ "$ID" == debian && "${VERSION_ID%%.*}" == 12 ]]
export PLAYWRIGHT_BROWSERS_PATH="$here/browser/cache"
npm ci --prefix "$here/browser" --ignore-scripts --no-audit --no-fund
# Use the independently verified r60 archive rather than an unpinned installed browser.
umask 077
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 180 \
  https://cdn.playwright.dev/dbazure/download/playwright/builds/chromium/1187/chromium-linux.zip -o "$tmp/chromium.zip"
[[ "$(stat -c %s "$tmp/chromium.zip")" == 182166967 ]]
printf '%s  %s\n' 395e829e88f9ff3fc108cc9a3db49907afd9f5860066e9678694b01a406ee979 "$tmp/chromium.zip" | sha256sum --check --status
target="$PLAYWRIGHT_BROWSERS_PATH/chromium-1187"
[[ ! -e "$target" ]]
mkdir -p "$target"
unzip -q "$tmp/chromium.zip" -d "$target"
bash "$here/browser-pin.sh"
# Dry-run only: no apt, root or sandbox workaround. Controller verifies package/library eligibility.
node "$here/browser/node_modules/playwright-core/cli.js" install-deps --dry-run chromium
