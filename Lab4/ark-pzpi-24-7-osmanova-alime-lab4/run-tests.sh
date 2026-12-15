#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

cleanup() {
  docker compose --profile test down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "=== DoseGuard Lab 4: Building & Running ESP32 IoT C++17 Test Suite ==="
docker compose --profile test up --build --abort-on-container-exit --exit-code-from iot-tests iot-tests
echo "=== Lab 4 Tests Passed Successfully ==="
