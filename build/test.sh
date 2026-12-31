#!/usr/bin/env bash
set -euo pipefail

# Run pure-Go static analysis (go vet) and tests for Solar Atlas.
# Explicitly includes /snap/bin in PATH and disables CGO (see AGENTS.md Traps).

export PATH="/snap/bin:${PATH}"
export CGO_ENABLED=0

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SKIP_VET=0
TEST_ARGS=()

usage() {
  cat <<'EOF'
Usage: test.sh [options] [-- <go-test-args...>]

Runs `CGO_ENABLED=0 go vet ./...` and `CGO_ENABLED=0 go test ./...`.

Options:
  --src <dir>       Source repository directory (default: repo root)
  --skip-vet        Skip `go vet ./...` and run only `go test`
  -h, --help        Show this help message

Examples:
  ./build/test.sh
  ./build/test.sh -v
  ./build/test.sh -- -v ./internal/server/...
EOF
}

log() {
  printf '[test %s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

die() {
  printf '[test %s] ERROR: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --src) SRC_DIR="$2"; shift 2 ;;
    --skip-vet) SKIP_VET=1; shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; TEST_ARGS+=("$@"); break ;;
    *) TEST_ARGS+=("$1"); shift ;;
  esac
done

command -v go >/dev/null 2>&1 || die "go not found (checked /snap/bin and PATH)"
[[ -d "$SRC_DIR" ]] || die "Source directory not found: ${SRC_DIR}"
[[ -f "${SRC_DIR}/go.mod" ]] || die "go.mod not found in source directory: ${SRC_DIR}"

if [[ "$SKIP_VET" -eq 0 ]]; then
  log "Running go vet in ${SRC_DIR}..."
  (cd "$SRC_DIR" && CGO_ENABLED=0 go vet ./...)
fi

if (( ${#TEST_ARGS[@]} == 0 )); then
  TEST_ARGS=("./...")
else
  # If caller passed only flags (e.g. -v) without a package pattern, append ./...
  HAS_PKG=0
  for arg in "${TEST_ARGS[@]}"; do
    if [[ "$arg" != -* ]]; then
      HAS_PKG=1
      break
    fi
  done
  if [[ "$HAS_PKG" -eq 0 ]]; then
    TEST_ARGS+=("./...")
  fi
fi

log "Running go test ${TEST_ARGS[*]} in ${SRC_DIR}..."
(cd "$SRC_DIR" && CGO_ENABLED=0 go test "${TEST_ARGS[@]}")
