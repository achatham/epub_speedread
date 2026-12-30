#!/bin/bash
set -e

# Colors for output
GREEN='\033[0;32m'
RED='\033[0;31m'
NC='\033[0m' # No Color

echo -e "${GREEN}Starting verification...${NC}"

# Run independent host checks (lint, build, functions build, Vitest) concurrently to save wall-clock time.
TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT

echo "1-4. Running Lint, Build (tsc + vite), Functions Build, and Unit Tests (Vitest) in parallel..."
npm run lint -- --max-warnings 0 >"$TMP_DIR/lint.log" 2>&1 &
PID_LINT=$!
npm run build >"$TMP_DIR/build.log" 2>&1 &
PID_BUILD=$!
npm --prefix functions run build >"$TMP_DIR/functions-build.log" 2>&1 &
PID_FUNCTIONS_BUILD=$!
npm run test >"$TMP_DIR/test.log" 2>&1 &
PID_TEST=$!

FAILED=0
wait "$PID_LINT" || { echo -e "${RED}Lint failed:${NC}"; cat "$TMP_DIR/lint.log"; FAILED=1; }
wait "$PID_BUILD" || { echo -e "${RED}Build failed:${NC}"; cat "$TMP_DIR/build.log"; FAILED=1; }
wait "$PID_FUNCTIONS_BUILD" || { echo -e "${RED}Functions build failed:${NC}"; cat "$TMP_DIR/functions-build.log"; FAILED=1; }
wait "$PID_TEST" || { echo -e "${RED}Unit tests failed:${NC}"; cat "$TMP_DIR/test.log"; FAILED=1; }

if [ "$FAILED" -ne 0 ]; then
  exit 1
fi
echo -e "${GREEN}✓ Lint, Build, Functions Build, and Unit Tests passed.${NC}"

echo "5. Running E2E Tests (Playwright in Docker against prebuilt dist/)..."
# E2E tests run in the pinned Playwright container (see docker-compose.yml) with
# host node_modules and dist/ bind-mounted — no custom image build needed.

# Ensure Playwright's bind-mounted output directories exist and are writable by
# the container's `ubuntu` user (uid 1000) regardless of host uid, and replace
# empty root-owned dirs if Docker auto-created them during an earlier run.
for dir in test-results playwright-report; do
  if [ -d "$dir" ] && [ ! -w "$dir" ]; then
    rmdir "$dir" 2>/dev/null || true
  fi
  mkdir -p "$dir"
  chmod -R a+rwX "$dir" 2>/dev/null || true
done

E2E_UID="$(id -u)" E2E_GID="$(id -g)" docker compose run --rm -e PLAYWRIGHT_USE_PREVIEW=1 e2e

echo -e "${GREEN}Verification successful! All checks passed.${NC}"
