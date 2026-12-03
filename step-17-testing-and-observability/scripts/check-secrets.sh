#!/usr/bin/env bash
# Proves SECURITY.md's secrets claim for real: greps the literal local
# dev values of this step's two secrets against committed source. Not a
# vitest test - @cloudflare/vitest-plugin's Workers runtime pool
# sandboxes the filesystem (node:fs can't read arbitrary repo files from
# inside it, confirmed by trying), so this runs as a plain shell script
# instead, outside that sandbox, where fs access is unrestricted.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ ! -f .dev.vars ]; then
  echo "No .dev.vars present - nothing to check against, skipping." >&2
  exit 0
fi

BETTER_AUTH_SECRET=$(grep '^BETTER_AUTH_SECRET=' .dev.vars | cut -d= -f2-)
REQUEST_STATE_HMAC_KEY=$(grep '^REQUEST_STATE_HMAC_KEY=' .dev.vars | cut -d= -f2-)

fail=0

if [ -n "$BETTER_AUTH_SECRET" ] && grep -rF -- "$BETTER_AUTH_SECRET" src/ wrangler.jsonc >/dev/null 2>&1; then
  echo "FAIL: BETTER_AUTH_SECRET's literal value appears in committed source." >&2
  fail=1
fi

if [ -n "$REQUEST_STATE_HMAC_KEY" ] && grep -rF -- "$REQUEST_STATE_HMAC_KEY" src/ wrangler.jsonc >/dev/null 2>&1; then
  echo "FAIL: REQUEST_STATE_HMAC_KEY's literal value appears in committed source." >&2
  fail=1
fi

if grep -nE "(BETTER_AUTH_SECRET|REQUEST_STATE_HMAC_KEY)\s*\?\?" src/*.ts >/dev/null 2>&1; then
  echo "FAIL: a committed fallback default is set for one of these secrets." >&2
  fail=1
fi

if [ "$fail" -eq 0 ]; then
  echo "OK: no secret value or fallback default found in committed source."
fi

exit $fail
