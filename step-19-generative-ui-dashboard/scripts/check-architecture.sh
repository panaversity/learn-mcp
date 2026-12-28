#!/usr/bin/env bash
# check-architecture.sh — Step 17/18 architecture check. Fails (non-zero) if any boundary in ARCHITECTURE.md is crossed.
#
# What this check ENFORCES (searchable rules):
#   R1  Required source folders exist (src/tools, src/sales, src/tenant, src/auth, src/orders, src/events, src/workflows, src).
#       Fails if a folder is missing or a search cannot run (no silent pass).
#   R2  The Postgres driver (`pg`) is imported ONLY in src/sales/db.ts. Tools, resources, widgets, skills, events,
#       workflows and orders never import the database driver directly.
#   R3  `set_config('app.tenant_id', ...)` is issued ONLY inside src/sales/db.ts (one transaction-scoped place).
#   R4  KV keys are built ONLY by tenant helpers (tenantSettingsKey/tenantKey) — no ad-hoc KV key strings at call sites.
#   R5  Durable Object names are built ONLY by tenantObjectName — no ad-hoc DO names at call sites.
#
# WHAT THIS CHECK CANNOT CATCH (documented honestly):
#   - Whether org filters are correct inside SQL; whether RLS policies are correctly defined in db/migrations.
#   - Whether a tool input schema accidentally accepts an orgId/userId at runtime (needs review + tests, not text search).
#   - Logic errors, auth bugs, or tenant leaks through application data flow that don't match the patterns above.
#   - Whether comments mentioning a pattern are excluded correctly in every edge case.
set -euo pipefail

SRC="src"
fail=0

note() { printf 'ARCHITECTURE CHECK: %s\n' "$*"; }

# ---- R1: required folders exist ----
for d in "$SRC" "$SRC/tools" "$SRC/sales" "$SRC/tenant" "$SRC/auth" "$SRC/orders" "$SRC/events" "$SRC/workflows"; do
  if [ ! -d "$d" ]; then
    note "FAIL R1: required folder missing: $d"
    fail=1
  fi
done
if [ "$fail" -ne 0 ]; then
  note "cannot continue; required folders missing"
  exit 1
fi

# grep wrapper: never silently pass if search itself fails; treat "no match" (1) as OK, error (>1) as failure.
search() {
  # search <pattern> <path...>
  local pattern="$1"; shift
  local out rc
  set +e
  out="$(grep -RInE "$pattern" "$@" 2>&1)"
  rc=$?
  set -e
  if [ "$rc" -gt 1 ]; then
    note "FAIL: search error for pattern '$pattern': $out"
    fail=1
    return
  fi
  printf '%s' "$out"
}

# ---- R2: pg driver only in src/sales/db.ts ----
pg_hits="$(search 'from "pg"|require\("pg"\)' "$SRC" || true)"
if [ -n "$pg_hits" ]; then
  offenders="$(printf '%s\n' "$pg_hits" | grep -vE '^src/sales/db\.ts:' || true)"
  if [ -n "$offenders" ]; then
    note "FAIL R2: pg driver imported outside src/sales/db.ts:"
    printf '%s\n' "$offenders"
    fail=1
  fi
fi

# ---- R3: set_config only in src/sales/db.ts (strip pure comment lines first) ----
sc_hits="$(search 'SELECT[[:space:]]+set_config' "$SRC" || true)"
if [ -n "$sc_hits" ]; then
  offenders="$(printf '%s\n' "$sc_hits" \
    | grep -vE '^src/sales/db\.ts:' \
    | grep -vE ':[[:space:]]*//' \
    | grep -vE ':[[:space:]]*\*' \
    | grep -vE ':[[:space:]]*#' \
    || true)"
  if [ -n "$offenders" ]; then
    note "FAIL R3: set_config issued outside src/sales/db.ts (non-comment):"
    printf '%s\n' "$offenders"
    fail=1
  fi
fi

# ---- R4: KV keys built only by tenant helpers ----
# No raw `kv.put(` / `kv.get(` / `kv.delete(` with a string literal key; key must be a tenant-helper variable.
kv_hits="$(search '\.(put|get|delete)\("[^"]' "$SRC" || true)"
if [ -n "$kv_hits" ]; then
  offenders="$(printf '%s\n' "$kv_hits" | grep -E 'kv\.(put|get|delete)' || true)"
  if [ -n "$offenders" ]; then
    note "FAIL R4: ad-hoc KV key string literal at call site (use tenantSettingsKey/tenantKey):"
    printf '%s\n' "$offenders"
    fail=1
  fi
fi

# ---- R5: Durable Object names built only by tenantObjectName ----
do_hits="$(search '(idFromName|getByName|idFromString)\("[^"]' "$SRC" || true)"
if [ -n "$do_hits" ]; then
  offenders="$(printf '%s\n' "$do_hits" | grep -vE 'tenantObjectName' || true)"
  if [ -n "$offenders" ]; then
    note "FAIL R5: ad-hoc Durable Object name at call site (use tenantObjectName):"
    printf '%s\n' "$offenders"
    fail=1
  fi
fi

if [ "$fail" -ne 0 ]; then
  note "FAILED"
  exit 1
fi
note "OK"
