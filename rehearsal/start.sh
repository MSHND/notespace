#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
test "${RENDER_EXTERNAL_URL:-}" = "https://pocket-we01-fictional-recovery.onrender.com"
test -z "${DATABASE_URL+x}"
[[ "${POCKET_REHEARSAL_TOKEN:-}" =~ ^[a-zA-Z0-9_-]{43}$ ]]
[[ "${POCKET_REHEARSAL_OWNER:-}" =~ ^[a-zA-Z0-9_-]{43}$ ]]
[[ "${POCKET_REHEARSAL_POLICY:-}" =~ ^[a-zA-Z0-9_-]{43}$ ]]
node -e 'const e=Date.parse(process.env.POCKET_REHEARSAL_END), d=e-Date.now(); if(!(d>0&&d<=7200000))process.exit(1)'
base="$PWD/node_modules/@embedded-postgres/linux-x64/native"
export LD_LIBRARY_PATH="$base/lib:$base/lib/postgresql"
export NODE_PATH="$PWD/node_modules"
temp="$(mktemp -d /tmp/pocket-host-fixture.XXXXXXXX)"
chmod 700 "$temp"
child=''
clean() {
  if [[ -n "$child" ]]; then kill "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; fi
  if [[ -f "$temp/data/postmaster.pid" ]]; then "$base/bin/pg_ctl" -D "$temp/data" -m fast -w stop >/dev/null || return 1; fi
  rm -rf -- "$temp"
}
trap clean EXIT
trap 'exit 1' TERM INT
umask 077
openssl rand -hex 32 > "$temp/db-password"
port="$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
"$base/bin/initdb" -D "$temp/data" -U pocket_fixture --locale=C --auth-local=reject --auth-host=scram-sha-256 --pwfile="$temp/db-password" --no-sync >"$temp/init.log" 2>&1
"$base/bin/pg_ctl" -D "$temp/data" -l "$temp/pg.log" -w start -o "-p $port -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c shared_buffers=24MB -c max_connections=12" >/dev/null
export POCKET_FIXTURE_PORT="$port" POCKET_FIXTURE_DIR="$temp/data"
node gate.js & child=$!
wait "$child"
child=''
