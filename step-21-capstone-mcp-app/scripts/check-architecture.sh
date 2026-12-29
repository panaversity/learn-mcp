#!/usr/bin/env bash
#
# Architecture check for the Stockroom Inventory MCP server (step 21).
# Enforces the rules in ARCHITECTURE.md and prints each violation as
# "FAIL [rule] message" with the file and line.
#
# It fails (never silently passes) when a required folder is missing or a
# search itself fails.
#
# What it cannot catch:
# - a violation reached indirectly: a re-export, a dynamic import(), a name in
#   a variable, or a Worker-only module imported through another module (the
#   Node-safe rule looks only at the modules scripts import directly);
# - anything about SQL correctness, row-level security or runtime behaviour;
# - what the code means, only what it textually imports and reads.
#
# Run from the step folder: bash scripts/check-architecture.sh

set -uo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

failed=0

rule_failed() {
  local rule=$1 message=$2 offenders=$3
  echo "FAIL [$rule] $message"
  printf '%s\n' "$offenders" | sed 's/^/  /'
  failed=1
}

for folder in src widgets test scripts migrations; do
  if [ ! -d "$folder" ]; then
    echo "FAIL [setup] required folder '$folder' is missing"
    exit 1
  fi
done

# grep -rnE over TypeScript sources. A grep error (status 2) fails the check
# instead of being read as "no matches"; status 1 simply means no match.
search() {
  local pattern=$1 path=$2
  local output status
  output=$(grep -rnE --include='*.ts' --include='*.tsx' "$pattern" "$path" 2>&1)
  status=$?
  if [ "$status" -gt 1 ]; then
    echo "FAIL [setup] search for '$pattern' in $path failed: $output"
    exit 1
  fi
  if [ "$status" -eq 0 ]; then printf '%s\n' "$output"; fi
  return 0
}

# Rule 1: one door to the database.
offenders=$(search 'from "pg"' src | grep -v '^src/postgres\.ts:' | grep -vE ':[0-9]+:import type ' || true)
if [ -n "$offenders" ]; then
  rule_failed "1" "only src/postgres.ts may import the pg client at runtime (type-only imports are allowed)" "$offenders"
fi

offenders=$(search "set_config\('app\.tenant_id'" src | grep -v '^src/postgres\.ts:' || true)
if [ -n "$offenders" ]; then
  rule_failed "1" "only src/postgres.ts may set the tenant" "$offenders"
fi

offenders=$(search 'client\.query\("(BEGIN|COMMIT|ROLLBACK)"' src | grep -v '^src/postgres\.ts:' || true)
if [ -n "$offenders" ]; then
  rule_failed "1" "only src/postgres.ts may open a transaction" "$offenders"
fi

# Rule 2: KV keys and Durable Object names only from src/tenant.ts.
offenders=$(search 'org:' src | grep -v '^src/tenant\.ts:' | grep -vE ':[0-9]+:[[:space:]]*(\*|//)' || true)
if [ -n "$offenders" ]; then
  rule_failed "2" "only src/tenant.ts may build a tenant-scoped name" "$offenders"
fi

# Rule 3: secrets only in their owning modules.
offenders=$(search 'env\.(BETTER_AUTH_SECRET|BETTER_AUTH_URL|CONFIRMATION_SECRET)' src \
  | grep -vE '^src/(auth|auth-pages|confirmations)\.ts:' || true)
if [ -n "$offenders" ]; then
  rule_failed "3" "only auth.ts, auth-pages.ts and confirmations.ts may read these secrets" "$offenders"
fi

# Rule 4: folder boundaries.
offenders=$(search 'from "[^"]*src/' widgets || true)
if [ -n "$offenders" ]; then
  rule_failed "4" "widgets must not import the Worker's src/ (they run in the host iframe)" "$offenders"
fi

offenders=$(search 'from "\.\./(widgets|test)' src || true)
if [ -n "$offenders" ]; then
  rule_failed "4" "src must not import widgets/ or test/" "$offenders"
fi

shared_modules=$(grep -rhoE 'from "\.\./src/[^"]+"' scripts | sed -E 's/from "\.\.\/src\/([^"]+)"/src\/\1/' | sort -u)
for module in $shared_modules; do
  if [ ! -f "$module" ]; then
    rule_failed "4" "scripts import $module, which does not exist" "$module"
    continue
  fi
  offenders=$(grep -nE 'from "cloudflare:workers"' "$module" | sed "s|^|$module:|" || true)
  if [ -n "$offenders" ]; then
    rule_failed "4" "scripts run in Node, so $module must not import cloudflare:workers" "$offenders"
  fi
done

if [ "$failed" -ne 0 ]; then
  echo "Architecture check failed."
  exit 1
fi

echo "Architecture check passed."
