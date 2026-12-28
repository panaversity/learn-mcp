#!/usr/bin/env bash
# =============================================================================
# check-architecture.sh — Step 17 architecture-boundary enforcement.
#
# Enforces the boundaries documented in ARCHITECTURE.md. CI runs this on every
# push; any violation prints `ARCHITECTURE VIOLATION [rule=...] <file>:<line>`
# and the script EXITS NON-ZERO. Missing required folders, missing checker
# files, or a failed search (grep exit >= 2, unreadable dir, awk error) ALSO
# exit non-zero — this script never "passes" something it could not check.
# Pure shell + grep + awk; no Node dependency. Portable across bash, git-bash,
# WSL, and Linux CI. Requires a `grep` with -E and an `awk`.
#
# Rules checked:
#   R0  required folders exist (src, src/tenant, src/tools, src/sales, src/events,
#       src/orders, src/auth, src/observability, test, test/tenancy, scripts, evals)
#   R1  db-driver-only-in-tenant-module: `pg` is imported ONLY in src/tenant/
#   R2  only-tenant-opens-transaction: SQL BEGIN/COMMIT/ROLLBACK only in src/tenant/
#   R3  only-tenant-sets-tenant: `set_config(...)` only in src/tenant/
#   R4  kv-keys-via-tenant-helpers: no string-literal KV key on SETTINGS_KV/kv
#   R5  durable-object-names-via-tenant-helpers: no string-literal idFromName(...)
#   R6  no-orgid-userid-in-tool-input: no org/user identity key in any tool
#       inputSchema (scripts/check-tool-schemas.awk; scans src/)
#
# WHAT THIS CANNOT CATCH (honesty; see ARCHITECTURE.md "enforcement limits"):
#   * TEXTUAL scan, not type-aware. Aliased imports (`import pg as db`),
#     re-exports through an intermediate module, `createRequire`, computed
#     member access (`obj["qu"+"ery"]`), dynamic `import(expr)` with a runtime
#     string, or SQL assembled at runtime can evade grep. R1 checks WHO imports
#     the driver, not that no raw query escapes forTenant; RLS + org_id filters
#     + query-check tests are the real backstop for query shape.
#   * R4/R5 check string-literal keys/names; a key built by string concatenation
#     that still (mis)builds a tenant path cannot be proven statically. `seg()`
#     sanitization + unit tests are the runtime guarantee.
#   * R6 inspects inputSchema text (inline object + one level of `const X = ...`
#     resolution); a schema built programmatically at runtime, or identity
#     smuggled inside a nested `z.record`, is not caught. `.strict()` schemas +
#     runtime membership re-checks are the backstop. Tool-call LOGGING safety
#     (no secrets/PII) is a code-review rule, not mechanically verified here.
#   * Comment lines (`//`, `*`, `/*`) are filtered best-effort; a comment or
#     string that quotes a forbidden token on a non-comment line can match.
# =============================================================================
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
SRC="$ROOT/src"
fail=0

err() { printf 'ARCHITECTURE ERROR: %s\n' "$*" >&2; fail=1; }
violation() { printf 'ARCHITECTURE VIOLATION [rule=%s] %s:%s %s\n' "$1" "$2" "$3" "$4" >&2; fail=1; }

# ---- R0: required folders must exist (fail, not pass, if missing) ----
for d in \
  src src/tenant src/tools src/sales src/events src/orders src/auth src/observability \
  test test/tenancy scripts evals
do
  if [ ! -d "$ROOT/$d" ]; then err "R0 required folder missing: $ROOT/$d"; fi
done

if [ "$fail" -ne 0 ]; then echo "check-architecture: FAIL" >&2; exit 1; fi

# ---- scan helper: fail (not pass) if the search itself fails ----
# scan <rule> <dir> <extended-regex>  → prints matching, non-comment lines
scan() {
  local rule="$1" dir="$2" pattern="$3"
  local raw rc=0 errfile
  errfile="$(mktemp)"
  raw="$(grep -rnE "$pattern" "$dir" --exclude-dir=node_modules --exclude-dir=dist 2>"$errfile")" || rc=$?
  if [ "$rc" -ge 2 ]; then
    err "R0 search failed [rule=$rule] in $dir (grep exit $rc): $(tr '\n' ' ' < "$errfile")"
    rm -f "$errfile"
    printf '%s\n' "__SCAN_FAILED__"
    return 0
  fi
  rm -f "$errfile"
  printf '%s\n' "$raw" | grep -vE ':[0-9]+:[[:space:]]*(//|\*|/\*)' || true
}

# match-field parser for grep -n output `file:line:content`
report_matches() { # <rule> <matches> <message> [allow_prefix]
  local rule="$1" matches="$2" message="$3" allow="${4:-}" line file rest lineno
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    file="${line%%:*}"; rest="${line#*:}"; lineno="${rest%%:*}"
    if [ -n "$allow" ]; then case "$file" in "$allow"*) continue;; esac; fi
    violation "$rule" "$file" "$lineno" "$message"
  done <<EOF
$matches
EOF
}

# =============================================================================
# R1: `pg` (DB driver) imported ONLY inside src/tenant/
# =============================================================================
R1='(from[[:space:]]+["'"'"']pg["'"'"']|require\(["'"'"']pg["'"'"']\)|import\(["'"'"']pg["'"'"']\))'
m="$(scan R1 "$SRC" "$R1")"
if [ "$m" = "__SCAN_FAILED__" ]; then :
elif [ -n "$m" ]; then
  # filter to non-tenant files
  kept="$(printf '%s\n' "$m" | grep -vE '^'"$SRC"'/tenant/' || true)"
  [ -n "$kept" ] && report_matches R1-db-driver-only-in-tenant-module "$kept" "imports DB driver 'pg'; only src/tenant may"
fi

# =============================================================================
# R2: SQL transaction control only in src/tenant/
# =============================================================================
R2='query\([[:space:]]*["'"'"'`](BEGIN|COMMIT|ROLLBACK)'
m="$(scan R2 "$SRC" "$R2")"
if [ "$m" = "__SCAN_FAILED__" ]; then :
elif [ -n "$m" ]; then
  kept="$(printf '%s\n' "$m" | grep -vE '^'"$SRC"'/tenant/' || true)"
  [ -n "$kept" ] && report_matches R2-only-tenant-opens-transaction "$kept" "opens/closes a transaction; only src/tenant may"
fi

# =============================================================================
# R3: set tenant only in src/tenant/
# =============================================================================
R3='set_config[[:space:]]*\('
m="$(scan R3 "$SRC" "$R3")"
if [ "$m" = "__SCAN_FAILED__" ]; then :
elif [ -n "$m" ]; then
  kept="$(printf '%s\n' "$m" | grep -vE '^'"$SRC"'/tenant/' || true)"
  [ -n "$kept" ] && report_matches R3-only-tenant-sets-tenant "$kept" "calls set_config; only src/tenant may set app.tenant_id"
fi

# =============================================================================
# R4: KV keys only via tenant helpers (no string-literal key)
# =============================================================================
R4='(SETTINGS_KV|\.kv|kv)\.(get|put|delete|list)[[:space:]]*\([[:space:]]*["'"'"'`]'
m="$(scan R4 "$SRC" "$R4")"
if [ "$m" = "__SCAN_FAILED__" ]; then :
elif [ -n "$m" ]; then report_matches R4-kv-keys-via-tenant-helpers "$m" "string-literal KV key; build keys with tenantKey/tenantSettingsKey/tenantKeyPrefix/tenantNoteKey"; fi

# =============================================================================
# R5: Durable Object names only via tenantObjectName; no string-literal idFromName
# =============================================================================
R5='idFromName[[:space:]]*\([[:space:]]*["'"'"'`]'
m="$(scan R5 "$SRC" "$R5")"
if [ "$m" = "__SCAN_FAILED__" ]; then :
elif [ -n "$m" ]; then report_matches R5-durable-object-names-via-tenant-helpers "$m" "string-literal DO name; use tenantObjectName(ctx,...)"; fi

# =============================================================================
# R6: no org/user identity in any tool inputSchema
# =============================================================================
if [ -f "$ROOT/scripts/check-tool-schemas.awk" ]; then
  SRC_LIST="$(mktemp)"
  if find "$SRC" \( -name node_modules -o -name dist \) -prune -o \( -name '*.ts' -o -name '*.tsx' \) -type f -print > "$SRC_LIST"; then
    if [ -s "$SRC_LIST" ]; then
      # `xargs` + null-delimiting would be nicer; filenames here have no spaces
      # shellcheck disable=SC2046
      if ! awk -f "$ROOT/scripts/check-tool-schemas.awk" $(cat "$SRC_LIST"); then fail=1; fi
    fi
  else
    err "R6 find failed in $SRC"
  fi
  rm -f "$SRC_LIST"
else
  err "R6 checker missing: $ROOT/scripts/check-tool-schemas.awk"
fi

if [ "$fail" -ne 0 ]; then echo "check-architecture: FAIL" >&2; exit 1; fi
echo "check-architecture: OK"
