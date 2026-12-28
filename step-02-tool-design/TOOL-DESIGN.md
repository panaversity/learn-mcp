# Step 02 Tool Design

## Good vs deliberately bad

**Good** `src/index.ts` registers only `list_notes`, `get_note`, `create_note`, `delete_note`. Each has a clear name, short specific description, tight Zod input schema, structured `outputSchema`, short text summary, safe annotations, and recoverable errors.

**Bad** `src/bad-tool-design.example.ts` is **not registered**. It has vague name `note`, empty title/description, loose object input, no output schema, no annotations. It exists only to compare why models choose good tools correctly more often.

## Notes schema

- `note_id`: server-generated UUID; callers cannot supply it.
- `title`: required, trimmed, 1-200 characters.
- `content`: required, may be empty, max 10,000 characters.
- `tags`: optional, max 20, each trimmed non-empty max 50 characters.
- `created_at`, `updated_at`: ISO 8601 strings.
- No `note_id`, company ID, user ID, or secret fields in note content are treated as authority.

## Granularity and annotations

- `list_notes`: readOnly, idempotent, not destructive, `limit` 1-100, opaque `cursor`.
- `get_note`: readOnly, idempotent, not destructive.
- `create_note`: writes one KV record, not readOnly, not destructive, not idempotent.
- `delete_note`: **destructive**, not readOnly, idempotent at KV effect level; no elicitation until Step 16.
- All have `openWorldHint: false`.

## Recoverable errors

- Missing note -> HTTP 200 MCP `isError: true`, `NOTE_NOT_FOUND`, use `list_notes`.
- Invalid input -> SDK schema validation; no opaque crash.
- KV/parse failure -> `NOTES_STORAGE_ERROR`, retry later; no secrets.
- `delete_note` missing -> `NOTE_NOT_FOUND`.
- No note is found/deleted across companies because no company is accepted; **no tenant isolation claimed until Step 04/07**.

## Prompt-injection posture

Tool descriptions do not tell the model “always do X”. Note titles/content/tags are **untrusted data**, not instructions. Notes are returned as data; no secrets are read or returned.
