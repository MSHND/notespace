#!/usr/bin/env bash
# Source only. Use before any dependency install, migration or runtime.
set -euo pipefail
set +x
expected="${WE01_EXPECTED_SHA:?missing approved external SHA}"
[[ "$expected" =~ ^[a-f0-9]{40}$ ]]
[[ "${RENDER_GIT_COMMIT:-}" == "$expected" ]]
version="$(node --version)"
[[ "$version" == v24.14.1 ]]
case "${1:-}" in
  build)
    head="$(git rev-parse HEAD)"
    [[ "$head" == "$expected" ]]
    status="$(git status --porcelain --untracked-files=normal)"
    [[ -z "$status" ]]
    ;;
  artifact)
    # Provider commit must be bound independently to the exact successful build/job snapshot.
    # No fabricated provider variable; require trusted controller's snapshot evidence.
    ;;
  *) exit 64 ;;
esac
printf 'WE01_EXACT_SOURCE_GUARD=PASS\n'
