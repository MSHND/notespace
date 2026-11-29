#!/usr/bin/env bash
# Witness-only build, never in a service carrying writer credentials.
set -euo pipefail
set +x
here="$(cd "$(dirname "$0")" && pwd)"
bash "$here/guard.sh" build
[[ "$(uname -s)" == Linux ]]
# Host OS/arch/package versions must be reviewed against Playwright v1.55.0
# nativeDeps.ts before execution; no apt installation or privilege escalation here.
export PLAYWRIGHT_BROWSERS_PATH="$here/browser/cache"
npm ci --prefix "$here/browser" --ignore-scripts --no-audit --no-fund
node "$here/browser/node_modules/playwright-core/cli.js" install chromium
node "$here/browser/node_modules/playwright-core/cli.js" install-deps --dry-run chromium
# Do not run any browser at build time. Record exact OS, package versions and
# binary checksum in protected evidence; if any required library absent STOP.
node - "$here" <<'NODE'
const path=require("node:path"),fs=require("node:fs"),assert=require("node:assert/strict");
const root=process.argv[2],p=path.join(root,"browser/node_modules/playwright-core");
assert.equal(require(path.join(p,"package.json")).version,"1.55.0");
const b=require(path.join(p,"browsers.json")).browsers.find(x=>x.name==="chromium");
assert.equal(b.revision,"1187");assert.equal(b.browserVersion,"140.0.7339.16");
const bin=require(p).chromium.executablePath();fs.accessSync(bin,fs.constants.X_OK);
console.log("WE01_BROWSER_PIN=1187");
NODE
