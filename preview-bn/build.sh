#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
test ! -e compiled
bash verify.sh compiled
(cd compiled/rehearsal && npm ci --no-audit --no-fund)
