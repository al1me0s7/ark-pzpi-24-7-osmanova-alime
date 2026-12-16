#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/../.." && pwd)"
TARGET="${1:-all}"

run_lab() {
  local name="$1"
  local script_path="$2"
  echo ""
  echo "============================================================"
  echo "Running ${name}..."
  echo "============================================================"
  bash "${script_path}"
}

case "${TARGET}" in
  lab2)
    run_lab "Lab 2 (PostgreSQL 16 + REST API)" "${ROOT_DIR}/Lab2/ark-pzpi-24-7-osmanova-alime-lab2/run-tests.sh"
    ;;
  lab3)
    run_lab "Lab 3 (Business Logic + Admin + RBAC + GDPR)" "${ROOT_DIR}/Lab3/ark-pzpi-24-7-osmanova-alime-lab3/run-tests.sh"
    ;;
  lab4)
    run_lab "Lab 4 (ESP32 IoT C++17 Client)" "${ROOT_DIR}/Lab4/ark-pzpi-24-7-osmanova-alime-lab4/run-tests.sh"
    ;;
  lab5)
    run_lab "Lab 5 (Full-Stack Deployment + Live IoT-to-Server E2E)" "${ROOT_DIR}/Lab5/ark-pzpi-24-7-osmanova-alime-lab5/run-tests.sh"
    ;;
  all)
    run_lab "Lab 2 (PostgreSQL 16 + REST API)" "${ROOT_DIR}/Lab2/ark-pzpi-24-7-osmanova-alime-lab2/run-tests.sh"
    run_lab "Lab 3 (Business Logic + Admin + RBAC + GDPR)" "${ROOT_DIR}/Lab3/ark-pzpi-24-7-osmanova-alime-lab3/run-tests.sh"
    run_lab "Lab 4 (ESP32 IoT C++17 Client)" "${ROOT_DIR}/Lab4/ark-pzpi-24-7-osmanova-alime-lab4/run-tests.sh"
    run_lab "Lab 5 (Full-Stack Deployment + Live IoT-to-Server E2E)" "${ROOT_DIR}/Lab5/ark-pzpi-24-7-osmanova-alime-lab5/run-tests.sh"
    echo ""
    echo "============================================================"
    echo "ALL DOSEGUARD TEST SUITES (LAB 2, LAB 3, LAB 4, LAB 5) PASSED"
    echo "============================================================"
    ;;
  *)
    echo "Usage: ./run-all-tests.sh [all|lab2|lab3|lab4|lab5]" >&2
    exit 2
    ;;
esac
