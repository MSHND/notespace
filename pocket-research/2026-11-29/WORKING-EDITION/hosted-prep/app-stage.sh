#!/usr/bin/env bash
# Exact candidate, two stages on ONE temporary web service. Never on production.
set -euo pipefail
set +x
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here/../../../.."
bash "$here/guard.sh" artifact
[[ "${RENDER_SERVICE_TYPE:-}" == web && "${RENDER_GIT_BRANCH:-}" == candidate/we01-hosted-paper16-20261202 ]]
[[ "${RENDER_SERVICE_ID:-}" =~ ^srv-[a-z0-9]+$ && "$RENDER_SERVICE_ID" != srv-da4nbjjtqb8s738cljkg ]]
[[ "${RENDER_EXTERNAL_HOSTNAME:-}" =~ ^pocket-we01-fictional(-[a-z0-9]+)?\.onrender\.com$ ]]
[[ "${RENDER_EXTERNAL_URL:-}" == "https://$RENDER_EXTERNAL_HOSTNAME" ]]
case "${WE01_APP_STAGE:?}" in
 inert)
   if compgen -e | grep -Eq '^(POCKET_|RENDER_API_KEY$|DATABASE_URL$|PG(HOST|USER|PASSWORD|DATABASE|SERVICE|PASSFILE)$)'; then exit 1; fi
   [[ ! -e /etc/secrets/we01-observer-bootstrap.json && ! -e we01-observer-bootstrap.json ]]
   case "${1:-}" in
    predeploy) printf 'WE01_INERT_NO_MIGRATION=PASS\n';;
    start) exec node -e 'require("node:http").createServer((q,s)=>{s.setHeader("Cache-Control","no-store");s.statusCode=q.method==="GET"&&q.url==="/healthz"?204:404;s.end()}).listen(Number(process.env.PORT),"0.0.0.0")';;
    *) exit 64;;
   esac;;
 active)
   # r3 fixed commands handle active predeploy/start after receipt validation.
   # The superseded observer-bootstrap route is deliberately unavailable.
   # Direct active invocation must never migrate, create a role or start the app.
   exit 64;;
 *) exit 64;;
esac
