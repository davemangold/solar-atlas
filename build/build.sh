#!/usr/bin/env bash
set -euo pipefail

# Build a static pure-Go Solar Atlas binary with embedded frontend assets and
# compile-time version metadata.

export PATH="/snap/bin:${PATH}"
export CGO_ENABLED=0

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
OUTPUT=""
VERSION_TAG=""
TARGET_COMMIT=""
BUILT_AT=""
SKIP_TESTS=0

usage() {
  cat <<'EOF'
Usage: build.sh [options]

Builds a static pure-Go binary (`CGO_ENABLED=0`) with embedded web assets and
version metadata injected via `-ldflags`.

Options:
  -o, --output <path>   Output binary path (default: <src>/bin/solaratlas)
  --src <dir>           Source repository directory (default: repo root)
  --version <val>       Override embedded main.version (default: git tag or short SHA)
  --commit <sha>        Override embedded main.commit (default: git HEAD SHA)
  --built-at <iso>      Override embedded main.builtAt (default: current UTC timestamp)
  --skip-tests          Skip `build/test.sh` (go vet + go test) before building
  -h, --help            Show this help message

Examples:
  ./build/build.sh                    # Vet, test, and build ./bin/solaratlas
  ./build/build.sh --skip-tests       # Fast local rebuild of ./bin/solaratlas
  ./build/build.sh -o /tmp/solaratlas # Build to a custom output path
EOF
}

log() {
  printf '[build %s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

die() {
  printf '[build %s] ERROR: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -o|--output) OUTPUT="$2"; shift 2 ;;
    --src) SRC_DIR="$2"; shift 2 ;;
    --version) VERSION_TAG="$2"; shift 2 ;;
    --commit) TARGET_COMMIT="$2"; shift 2 ;;
    --built-at) BUILT_AT="$2"; shift 2 ;;
    --skip-tests) SKIP_TESTS=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "Unknown option: $1 (use --help for usage)" ;;
  esac
done

command -v go >/dev/null 2>&1 || die "go not found (checked /snap/bin and PATH)"
[[ -d "$SRC_DIR" ]] || die "Source directory not found: ${SRC_DIR}"
[[ -f "${SRC_DIR}/go.mod" ]] || die "go.mod not found in source directory: ${SRC_DIR}"

SRC_DIR="$(cd "$SRC_DIR" && pwd)"

if [[ -z "$OUTPUT" ]]; then
  OUTPUT="${SRC_DIR}/bin/solaratlas"
elif [[ "$OUTPUT" != /* ]]; then
  OUTPUT="$(pwd)/${OUTPUT}"
fi

if [[ -z "$TARGET_COMMIT" ]]; then
  if command -v git >/dev/null 2>&1 && git -C "$SRC_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    TARGET_COMMIT="$(git -C "$SRC_DIR" rev-parse HEAD 2>/dev/null || printf 'unknown')"
  else
    TARGET_COMMIT="unknown"
  fi
fi

if [[ -z "$VERSION_TAG" ]]; then
  if command -v git >/dev/null 2>&1 && git -C "$SRC_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    VERSION_TAG="$(git -C "$SRC_DIR" describe --tags --exact-match 2>/dev/null || git -C "$SRC_DIR" rev-parse --short=12 HEAD 2>/dev/null || printf 'dev')"
    if [[ -n "$(git -C "$SRC_DIR" status --porcelain 2>/dev/null || true)" ]]; then
      VERSION_TAG="${VERSION_TAG}-dirty"
    fi
  else
    VERSION_TAG="dev"
  fi
fi

if [[ -z "$BUILT_AT" ]]; then
  BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
fi

if [[ "$SKIP_TESTS" -eq 0 ]]; then
  if [[ -x "${SCRIPT_DIR}/test.sh" ]]; then
    "${SCRIPT_DIR}/test.sh" --src "$SRC_DIR"
  else
    log "Running go vet and go test in ${SRC_DIR}..."
    (cd "$SRC_DIR" && CGO_ENABLED=0 go vet ./... && CGO_ENABLED=0 go test ./...)
  fi
else
  log "Skipping tests (--skip-tests)"
fi

mkdir -p "$(dirname "$OUTPUT")"

SHORT_SHA="${TARGET_COMMIT:0:12}"
LDFLAGS="-s -w -X main.version=${VERSION_TAG} -X main.commit=${TARGET_COMMIT} -X main.builtAt=${BUILT_AT}"
log "Building static binary -> ${OUTPUT} (version=${VERSION_TAG}, commit=${SHORT_SHA})..."
(cd "$SRC_DIR" && CGO_ENABLED=0 go build -trimpath -ldflags "$LDFLAGS" -o "$OUTPUT" ./cmd/solaratlas)

log "Built binary verified: $("$OUTPUT" -version)"
