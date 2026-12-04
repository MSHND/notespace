#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/compiled/rehearsal"
exec bash start.sh
