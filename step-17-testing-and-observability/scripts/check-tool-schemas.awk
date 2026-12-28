# check-tool-schemas.awk — R6 checker (pure awk; no node). Invoked by check-architecture.sh.
# Finds `inputSchema:` inside registerTool/registerAppTool(...) regions, extracts the balanced value,
# resolves one level of `const X = z.object({...})`, strips comments, flags identity keys.
# Identity keys must NEVER appear in tool input; tenant identity comes only from the verified token.
# LIMITS: textual scan (not type-aware); runtime `.strict()` + membership re-checks are the backstop.
BEGIN {
  # identity keys that must not appear in an input schema (value side `:`)
  IDENTITY = "(^|[^A-Za-z0-9_])(org_id|orgId|organization|organizationId|organization_id|org|user_id|userId|user|tenant|tenant_id|tenantId|company_id|companyId)[[:space:]]*:"
  violations = 0
}

# collect every file's full text so we can resolve named schemas across files
{ file = FILENAME; text[file] = text[file] $0 "\n" }

END {
  # build named-schema map: const X = z.object( ...balanced... ) / z.strictObject
  for (f in text) {
    s = text[f]; n = length(s); p = 1
    while (p <= n) {
      rest = substr(s, p)
      # find "const NAME ... = z.object(" or "z.strictObject("
      if (match(rest, /const[[:space:]]+[A-Za-z0-9_]+[[:space:]]*(:[^=]+)?=[[:space:]]*z\.(object|strictObject)[[:space:]]*\(/)) {
        head = substr(rest, RSTART, RLENGTH)
        # extract NAME
        name = head
        sub(/^const[[:space:]]+/, "", name)
        sub(/[[:space:]].*$/, "", name)
        # find open paren of z.object(
        openIdx = p + RSTART + RLENGTH - 2  # points at '('
        closeIdx = findMatch(s, openIdx, "(", ")")
        if (closeIdx > 0) {
          defs[name] = substr(s, openIdx, closeIdx - openIdx + 1)
        }
        p += RSTART + RLENGTH
      } else break
    }
  }

  # scan registration regions for inputSchema
  for (f in text) {
    s = text[f]; n = length(s); p = 1
    while (p <= n) {
      rest = substr(s, p)
      if (match(rest, /register(App)?Tool[[:space:]]*\(/)) {
        regStart = p + RSTART + RLENGTH - 1     # at '('
        regEnd = findMatch(s, regStart, "(", ")")
        region = (regEnd > 0) ? substr(s, regStart, regEnd - regStart + 1) : substr(s, regStart)
        scanRegion(region, f)
        p = (regEnd > 0) ? regEnd : n
      } else break
    }
  }

  if (violations > 0) {
    printf "check-tool-schemas: %d violation(s)\n", violations > "/dev/stderr"
    exit 1
  }
}

function scanRegion(region, file,   q, m, valStart, valEnd, expr) {
  q = 1
  while (q <= length(region)) {
    rest = substr(region, q)
    if (match(rest, /inputSchema[[:space:]]*:/)) {
      valStart = q + RSTART + RLENGTH - 1
      while (valStart <= length(region) && substr(region, valStart, 1) ~ /[[:space:]]/) valStart++
      valEnd = valueEnd(region, valStart)
      expr = substr(region, valStart, valEnd - valStart + 1)
      checkExpr(expr, file)
      q = valEnd + 1
    } else break
  }
}

function valueEnd(s, start,   ch, i, cb, after, rest, mm) {
  ch = substr(s, start, 1)
  if (ch == "(" || ch == "{" || ch == "[") {
    cb = (ch == "(") ? ")" : (ch == "{" ? "}" : "]")
    after = findMatch(s, start, ch, cb)
    if (after <= 0) return start
    # include trailing .method(...) chains
    while (1) {
      rest = substr(s, after + 1)
      if (match(rest, /^[[:space:]]*\.[A-Za-z]+[[:space:]]*\(/)) {
        paren = after + 1 + RSTART + RLENGTH - 1
        pEnd = findMatch(s, paren, "(", ")")
        if (pEnd <= 0) break
        after = pEnd
      } else break
    }
    return after
  }
  # bare identifier / dotted name
  i = start
  while (i <= length(s) && substr(s, i, 1) ~ /[A-Za-z0-9_.$]/) i++
  return i - 1
}

function checkExpr(expr, file,   name, def, cleaned, key) {
  # resolve bare identifier
  if (match(expr, /^[A-Za-z0-9_.$]+$/)) {
    name = expr
    sub(/.*\./, "", name)
    if (name in defs) expr = defs[name]
  }
  # one level: substitute named schemas referenced inside (e.g. .extend(X))
  for (name in defs) {
    gsub("(^|[^A-Za-z0-9_])" name "([^A-Za-z0-9_]|$)", "\\1" defs[name] "\\2", expr)
  }
  # strip comments
  gsub(/\/\*[^*]*\*\//, " ", expr)
  gsub(/\/\/[^\n]*/, " ", expr)
  if (match(expr, IDENTITY)) {
    key = substr(expr, RSTART, RLENGTH)
    printf "ARCHITECTURE VIOLATION [rule=R6-no-orgid-userid-in-tool-input] %s:%d identity key in inputSchema: %s\n", file, lineOf(file, expr), key > "/dev/stderr"
    violations++
  }
}

function lineOf(file, needle,   s, idx, before, i, cnt) {
  s = text[file]; idx = index(s, substr(needle, 1, 30))
  if (idx <= 0) return 0
  before = substr(s, 1, idx); cnt = 1
  for (i = 1; i <= length(before); i++) if (substr(before, i, 1) == "\n") cnt++
  return cnt
}

# find matching close for open bracket at position `open` (1-based). returns close index or 0.
function findMatch(s, open, ob, cb,   depth, i, ch, n) {
  n = length(s); depth = 0
  for (i = open; i <= n; i++) {
    ch = substr(s, i, 1)
    if (ch == "\"" || ch == "'" || ch == "`") { i = skipString(s, i); continue }
    if (ch == ob) depth++
    else if (ch == cb) { depth--; if (depth == 0) return i }
  }
  return 0
}

function skipString(s, i,   q, j, n) {
  q = substr(s, i, 1); n = length(s)
  for (j = i + 1; j <= n; j++) {
    if (substr(s, j, 1) == "\\") { j++; continue }
    if (substr(s, j, 1) == q) return j
  }
  return n
}
