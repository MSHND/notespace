#!/usr/bin/env bash
# Exact candidate, two stages on ONE temporary web service. Never on production.
set -euo pipefail
set +x
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here/../../../.."
bash "$here/guard.sh" artifact
[[ "${RENDER_SERVICE_TYPE:-}" == web && "${RENDER_GIT_BRANCH:-}" == candidate/we01-hosted-g25-20261129 ]]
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
   # Expected service ID and external URL come ONLY from the authenticated create/readback receipt.
   [[ "$RENDER_SERVICE_ID" == "${WE01_EXPECTED_APP_SERVICE_ID:?}" ]]
   [[ "$RENDER_EXTERNAL_URL" == "${WE01_EXPECTED_APP_ORIGIN:?}" ]]
   [[ "${POCKET_SYNC_TRUSTED_ORIGIN:?}" == "$RENDER_EXTERNAL_URL" && "${POCKET_SYNC_RP_ID:?}" == "$RENDER_EXTERNAL_HOSTNAME" ]]
   [[ "${POCKET_WE01_HOSTED_FICTIONAL:-}" == 1 ]]
   expiry="$(date -u -d "${POCKET_WE01_HOSTED_EXPIRES_AT:?}" +%s)"
   now="$(date -u +%s)"
   (( expiry>now && expiry-now<=1800 ))
   # Validate exact reviewed production config before migration or launch.
   node -e 'try{const c=require("./sync-service/pocket-sync-server-config.js").createProductionServerConfig({environment:process.env});if(!c.hostedFictional)process.exit(1)}catch{process.exit(1)}'
   case "${1:-}" in
    predeploy)
     [[ -r /etc/secrets/we01-observer-bootstrap.json ]]
     # No file copy, echo, argv or build step containing verifier.
     npm run sync:db:migrate
     node "$here/bootstrap-observer.js" < /etc/secrets/we01-observer-bootstrap.json
     ;;
    start) exec npm run sync:production;;
    *) exit 64;;
   esac;;
 *) exit 64;;
esac
