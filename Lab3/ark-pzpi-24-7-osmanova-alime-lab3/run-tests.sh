#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

cleanup() {
  docker compose --profile test down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "=== DoseGuard Lab 3: Running PostgreSQL 16 + Business Logic & Admin Test Suite ==="
docker compose --profile test up --build --abort-on-container-exit --exit-code-from test-runner test-runner
echo "=== Lab 3 Tests Passed Successfully ==="
