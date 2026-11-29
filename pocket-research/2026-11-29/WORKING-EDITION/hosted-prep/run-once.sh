#!/usr/bin/env bash
# One job only. Controller enforces global job/resource deadlines and no rerun.
set -euo pipefail
set +x
umask 077
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../../.." && pwd)"
cd "$root"
bash "$here/guard.sh" artifact
[[ "$(id -u)" -ne 0 && "${NODE_ENV:-}" == production ]]
# The separate base must not hold writer/provider credentials, even in parent env.
if compgen -e | grep -Eq '^(POCKET_|RENDER_API_KEY$|DATABASE_URL$|PG(HOST|USER|PASSWORD|DATABASE|SERVICE|PASSFILE)$|AWS_|GITHUB_TOKEN$|GH_TOKEN$)'; then exit 1; fi
[[ "${WE01_HOSTED_SHA:?}" == "$WE01_EXPECTED_SHA" ]]
[[ "${WE01_HOSTED_ORIGIN:?}" =~ ^https://pocket-we01-fictional(-[a-z0-9]+)?\.onrender\.com$ ]]
[[ "${WE01_HOSTED_DB_HOST:?}" =~ ^dpg-[a-z0-9]+-a$ && "$WE01_HOSTED_DB_HOST" != dpg-da4nb8jtqb8s738ckppg-a ]]
# Provider controller independently verifies job snapshot and separate isolation before start.
# Minimum time for smoke/preflight + unchanged test; observer expiry equals policy deadline.
end="$(date -u -d "${WE01_POLICY_EXPIRES_AT:?}" +%s)"
now="$(date -u +%s)"
(( end-now >= 450 && end-now <= 1800 ))
bash "$here/browser-pin.sh"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
# Construct the minimal environment without secret-bearing argv. Node launcher
# below passes only explicit environment keys via spawn, never via command args.
export WE01_RUN_TMP="$tmp"
node "$here/witness-launch.js"
