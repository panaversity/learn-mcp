#!/usr/bin/env bash
# Step 17: the architecture check (ARCHITECTURE.md). Run from the step folder:
#   bash scripts/check-architecture.sh        (CI runs it on every push)
#
# Each rule in ARCHITECTURE.md that a text search can check is checked here.
# It fails, naming the rule, file and line, when it finds the forbidden thing
# outside the files the rule allows. It also fails, rather than passes, if a
# folder it checks is missing or a search itself errors, so a renamed folder
# can't turn the check silently green.
#
# What it CANNOT catch (a text search reads lines, not meaning):
#   * code that hides what it does: a computed import (import(name)), a
#     re-export that passes the driver through another file, a SQL string built
#     from pieces ("BEG" + "IN"), env read through a variable (const e = env; e[k]);
#   * whether a rule is right, only whether the code keeps it;
#   * rule 6 (no tool takes a company or user id as input): that is checked at
#     run time by test/contract/tools.test.ts, which reads the real schemas;
#   * behaviour: a tool that uses forTenant correctly but queries the wrong
#     company's rows is caught by the cross-tenant tests, not here.
# Comment lines (starting with // or *) are skipped, so prose may name the
# things the rules forbid.
set -uo pipefail

cd "$(dirname "$0")/.." || { echo "check-architecture: can't find the step folder" >&2; exit 2; }

failures=0
fail() { echo "FAIL [$1] $2"; failures=$((failures + 1)); }

# Every folder and file a rule names must exist.
for path in src src/db src/db/client.ts src/db/tenant.ts src/tenant/names.ts src/settings/store.ts \
            src/auth/auth.ts src/server.ts src/tools src/security src/observability; do
  [ -e "$path" ] || { echo "check-architecture: $path is missing, so the rules that name it can't be checked. Update ARCHITECTURE.md and this script together." >&2; exit 2; }
done

# search PATTERN: grep -rnE over src/**/*.ts, skipping comment lines.
# Exits the whole script if grep itself fails (status 2), never treats that as "no match".
search() {
  local out status
  out=$(grep -rnE --include='*.ts' -- "$1" src)
  status=$?
  if [ "$status" -gt 1 ]; then echo "check-architecture: grep failed (status $status) on pattern: $1" >&2; exit 2; fi
  # file:line:text -> drop lines whose text is a comment.
  printf '%s\n' "$out" | grep -vE '^[^:]+:[0-9]+:[[:space:]]*(//|\*|/\*)' | grep -v '^$' || true
}

# report RULE FINDINGS ALLOWED_REGEX: fail for each finding whose file doesn't match ALLOWED_REGEX.
report() {
  local rule="$1" findings="$2" allowed="$3" line file
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    file="${line%%:*}"
    if [ -n "$allowed" ] && [[ "$file" =~ $allowed ]]; then continue; fi
    fail "$rule" "${line:0:220}"
  done <<< "$findings"
}

# Rule 1: only src/db/ opens a transaction or a connection; only src/db/tenant.ts sets the tenant.
report "1 transactions only in src/db" "$(search '\b(withDb|inTransaction)\(|["'"'"'`][[:space:]]*([Bb][Ee][Gg][Ii][Nn]|[Cc][Oo][Mm][Mm][Ii][Tt]|[Rr][Oo][Ll][Ll][Bb][Aa][Cc][Kk]|[Ss][Tt][Aa][Rr][Tt] [Tt][Rr][Aa][Nn][Ss][Aa][Cc][Tt][Ii][Oo][Nn])\b')" '^src/db/'
report "1 only forTenant sets the tenant" "$(search 'set_config')" '^src/db/tenant\.ts$'

# Rule 2: only src/db/client.ts imports the database driver as code (type-only imports are fine),
# and nothing outside src/db/ imports src/db/client.ts.
report "2 the driver only in src/db/client.ts" "$(search 'from "pg"|require\("pg"\)|import\("pg"\)' | grep -v 'import type ')" '^src/db/client\.ts$'
report "2 nothing outside src/db imports db/client" "$(search 'from "[./]*db/client"|from "\./client"')" '^src/db/'

# Rule 3: Durable Object names only from tenantObjectName; KV only in src/settings/store.ts;
# a tenant-prefixed key ("org:...") is built only in src/tenant/names.ts.
report "3 DO names only from tenantObjectName" "$(search '\b(getByName|idFromName)\(' | grep -v 'tenantObjectName(')" ''
report "3 DO ids never random or from input" "$(search '\bnewUniqueId\(|\bidFromString\(')" ''
report "3 KV only in src/settings/store.ts" "$(search '\b(kv|KV|CONFIG)\.(get|put|delete|list|getWithMetadata)\(' | grep -v 'storage\.kv\.')" '^src/settings/store\.ts$'
report "3 tenant keys only from the tenant helpers" "$(search '["'"'"'`]org:')" '^src/tenant/names\.ts$'

# Rule 4: secrets are read from env in one place each.
report "4 BETTER_AUTH_SECRET only in src/auth/auth.ts" "$(search '\bBETTER_AUTH_SECRET\b')" '^src/auth/auth\.ts$'
report "4 CONFIRM_STATE_KEY only in src/server.ts" "$(search 'env\.CONFIRM_STATE_KEY\b')" '^src/server\.ts$'
# The two allowed names are blanked out first, so a line that reads one of them
# and another secret is still caught.
report "4 no other secret read from env" "$(search 'env\.[A-Z0-9_]*(SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE)' | sed -E 's/env\.(BETTER_AUTH_SECRET|CONFIRM_STATE_KEY)\b//g' | grep -E 'env\.[A-Z0-9_]*(SECRET|TOKEN|PASSWORD|API_KEY|PRIVATE)' || true)" ''

# Rule 5: the lower layers never import the upper ones.
for layer in db tenant security observability; do
  report "5 src/$layer never imports tools, server or index" "$(search 'from "\.\./(tools|server|index)[/"]' | grep "^src/$layer/")" ''
done

if [ "$failures" -gt 0 ]; then
  echo "check-architecture: $failures problem(s). Fix the code, or, if a rule is wrong, change ARCHITECTURE.md and this script in a separate commit first."
  exit 1
fi
echo "check-architecture: all rules hold (see ARCHITECTURE.md; rule 6 is checked by test/contract/tools.test.ts)."
