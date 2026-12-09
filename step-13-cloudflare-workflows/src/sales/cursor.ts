/**
 * Cursor pagination for list_orders. A model's context is small, so tools
 * return pages, not whole tables.
 *
 * A page ends at some order. The cursor records where (its date and number),
 * so the next page continues with the orders that sort after it:
 *
 *   where (order_date, order_number) < (cursor date, cursor number)
 *
 * This is "keyset" pagination. Unlike OFFSET, it stays fast on page 100, and
 * an order created while someone is paging never shifts the rest by one.
 *
 * The cursor also carries a fingerprint of the filters it was made for, so a
 * cursor from one search can't be reused with different filters (which would
 * silently skip or repeat orders). From step 7 those "filters" also include
 * the company and user from the tenant context (book lesson 18.12), so a
 * cursor made by another person or company is refused rather than reused.
 * Only a hash of them is stored, never the ids. Even without this check a
 * cursor couldn't leak data: the company always comes from the verified
 * token, so a foreign cursor would only page through the caller's own orders.
 *
 * It is opaque to the model: base64url-encoded JSON it should pass back as is.
 */
export type CursorPosition = { orderDate: string; orderNumber: string };

type Encoded = { d: string; n: string; f: string };

export async function encodeCursor(position: CursorPosition, filters: unknown): Promise<string> {
  const payload: Encoded = { d: position.orderDate, n: position.orderNumber, f: await fingerprint(filters) };
  return toBase64Url(JSON.stringify(payload));
}

/** Returns the position, or null if the cursor is malformed or was made for other filters. */
export async function decodeCursor(cursor: string, filters: unknown): Promise<CursorPosition | null> {
  let payload: Partial<Encoded>;
  try {
    payload = JSON.parse(fromBase64Url(cursor)) as Partial<Encoded>;
  } catch {
    return null;
  }
  const valid =
    typeof payload.d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(payload.d) &&
    typeof payload.n === "string" && /^SO-\d{5}$/.test(payload.n) &&
    payload.f === (await fingerprint(filters));
  return valid ? { orderDate: payload.d!, orderNumber: payload.n! } : null;
}

/** A short hash of the filters (not secret, just a mismatch check). */
async function fingerprint(filters: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(filters));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

function toBase64Url(text: string): string {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): string {
  if (!/^[A-Za-z0-9_-]{1,400}$/.test(text)) throw new Error("not base64url");
  return atob(text.replace(/-/g, "+").replace(/_/g, "/"));
}
