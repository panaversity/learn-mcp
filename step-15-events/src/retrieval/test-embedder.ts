// A deterministic stand-in for bge-m3, for unit tests and CI (book field guide
// F4 calls its version test-lexicon-v1). It is NOT a model: it proves the
// wiring (tenant scoping, citations, the threshold) without a network or an
// account, and gives the same numbers on every machine. Retrieval QUALITY is
// measured with the real model (npm run eval:retrieval).
//
// How it works: lowercase the text, rewrite a few phrases and synonyms to one
// shared word ("purchase order" and "PO" both become "po"), drop small common
// words, then hash every remaining word into one of 1,024 slots and normalize
// the vector to length 1. Texts that share words share slots, so they point
// in a similar direction and their cosine distance is small.
//
// Imports nothing, so scripts/embed.mjs can import this file directly.

/** Stored with every vector it makes, so its rows never mix with bge-m3's. */
export const TEST_EMBEDDER_MODEL = "test-lexicon-v1";

const SIZE = 1024;

// Phrases first (longest first), then single words. Kept small on purpose:
// a real model learns these from usage; here they are written down.
const PHRASES: [RegExp, string][] = [
  [/\bpurchase orders?\b/g, "po"],
  [/\bnew (customers?|clients?|accounts?)\b|\bfirst orders?\b/g, "newcustomer"],
  [/\bmoney back\b|\b(send|give|take|bring) (it |them )?back\b|\bchanged? (their|his|her|my) mind\b/g, "return"],
  [/\bpay later\b|\bpayment terms?\b|\bnet \d+\b/g, "credit"],
  [/\bsign off\b|\bsign-off\b/g, "approval"],
  [/\bwithout (wires|cables?)\b|\bcord-?less\b/g, "wireless"],
  [/\bper ?cent\b/g, "%"],
  [/\bon account\b|\bowe[sd]?\b/g, "credit"],
  [/\bwrites? off\b|\bwritten off\b|\bwrite-off\b/g, "writeoff"],
];

const SYNONYMS: Record<string, string> = {
  // discounts
  discount: "discount", discounts: "discount", off: "discount", markdown: "discount", reduction: "discount", rebate: "discount", cheaper: "discount", deal: "discount",
  // returns
  return: "return", returns: "return", returned: "return", refund: "return", refunds: "return", refunded: "return", exchange: "return", exchanges: "return",
  opened: "opened", unsealed: "opened", used: "opened", unboxed: "opened",
  damaged: "damaged", broken: "damaged", faulty: "damaged", defective: "damaged",
  // credit terms
  credit: "credit", terms: "credit", invoice: "invoice", invoices: "invoice", overdue: "overdue", late: "overdue", due: "due",
  limit: "limit", limits: "limit", maximum: "limit", max: "limit", cap: "limit", most: "limit", biggest: "limit",
  standard: "standard", normal: "standard", usual: "standard", regular: "standard",
  // approvals
  approve: "approval", approves: "approval", approved: "approval", approval: "approval", manager: "approval", permission: "approval", allowed: "allowed", allow: "allowed", may: "allowed", can: "allowed",
  // products
  music: "audio", listen: "audio", listening: "audio", sound: "audio", audio: "audio", speaker: "audio", headphones: "audio", earbuds: "audio",
  wireless: "wireless", bluetooth: "wireless",
  charge: "power", charging: "power", charger: "power", battery: "power", power: "power",
  phone: "phone", phones: "phone", mobile: "phone", smartphone: "phone", iphone: "phone",
  storage: "storage", backup: "storage", files: "storage", drive: "storage", ssd: "storage",
  tv: "display", monitor: "display", screen: "display", display: "display", projector: "display",
  scan: "barcode", scanner: "barcode", barcode: "barcode", checkout: "barcode",
  cable: "cable", cables: "cable", cord: "cable", lead: "cable",
};

const STOP = new Set(
  "a an and are as at be by do does for from get give has have how i if in is it its me my of on or our that the their them they this to us was we what when where which who will with you your any there than then into about".split(" "),
);

/** The words (after phrases and synonyms) that the vector is built from. Exported for tests. */
export function testTokens(text: string): string[] {
  let t = text.toLowerCase();
  for (const [pattern, word] of PHRASES) t = t.replace(pattern, ` ${word} `);
  return t
    .split(/[^a-z0-9%$.]+/)
    .map((w) => w.replace(/^[.$]+|[.]+$/g, ""))
    .filter((w) => w.length > 0 && !STOP.has(w))
    .map((w) => SYNONYMS[w] ?? (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w));
}

/** FNV-1a, a small, fast, well-known string hash. */
function hash(word: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) {
    h ^= word.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** One 1,024-number vector of length 1. The same text always gives the same vector. */
export function testEmbed(text: string): number[] {
  const vector = new Array<number>(SIZE).fill(0);
  const tokens = testTokens(text);
  // A text of only small words still needs a direction: a zero vector has no
  // cosine distance to anything (pgvector would return NaN).
  // Each distinct word counts once: a rule that says "returned ... refund" isn't twice as much about returns.
  for (const token of tokens.length > 0 ? new Set(tokens) : ["__empty__"]) {
    const h = hash(token);
    vector[h % SIZE]! += (h & 0x80000000) === 0 ? 1 : -1;
  }
  const length = Math.hypot(...vector);
  return vector.map((x) => x / length);
}
