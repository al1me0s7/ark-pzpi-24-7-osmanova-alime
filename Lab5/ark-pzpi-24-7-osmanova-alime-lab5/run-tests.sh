#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

ENV_FILE=".env"
if [ ! -f "$ENV_FILE" ]; then
  ENV_FILE=".env.example"
fi

cleanup() {
  docker compose --env-file "$ENV_FILE" --profile test down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "=== DoseGuard Lab 5: Full-Stack Deployment & Live IoT-to-Backend E2E Verification ==="
docker compose --env-file "$ENV_FILE" --profile test up --build --abort-on-container-exit --exit-code-from e2e-runner e2e-runner
echo "=== Lab 5 E2E Deployment Verification Passed Successfully ==="
