#!/usr/bin/env bash
set -euo pipefail
set +x
here="$(cd "$(dirname "$0")" && pwd)"
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 && "$(node --version)" == v24.14.1 ]]
. /etc/os-release
[[ "$ID" == debian && "${VERSION_ID%%.*}" == 12 ]]
bin="$here/browser/cache/chromium-1187/chrome-linux/chrome"
[[ -x "$bin" && ! -L "$bin" ]]
printf '%s  %s\n' 2fa605e3639b8cfbe8037d0b8e0324dbf7f9e6ad7beb345374ecd26764e2d92b "$bin" | sha256sum --check --status
node - "$here" <<'NODE'
const path=require("node:path"),assert=require("node:assert/strict");
const p=path.join(process.argv[2],"browser/node_modules/playwright-core");
assert.equal(require(path.join(p,"package.json")).version,"1.55.0");
const b=require(path.join(p,"browsers.json")).browsers.find(x=>x.name==="chromium");
assert.equal(b.revision,"1187");assert.equal(b.browserVersion,"140.0.7339.16");
NODE
libs="$(ldd "$bin")"
if grep -q 'not found' <<<"$libs"; then exit 1; fi
printf 'WE01_BROWSER_DIGEST_AND_LINKAGE=PASS\n'
