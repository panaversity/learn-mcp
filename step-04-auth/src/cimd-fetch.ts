// A careful fetcher for Client ID Metadata Documents (CIMD) on Cloudflare Workers.
//
// What it does: only https, no credentials in the URL, only GET and HEAD, refuses private and
// special-use addresses (checked through DNS-over-HTTPS), and never follows redirects.
// A 304 Not Modified passes through, because Better Auth revalidates cached documents with If-None-Match.
//
// What it cannot do: Workers fetch() cannot pin the connection to the address we checked, so a DNS
// answer could in theory change between our check and the real request (DNS rebinding).
// This is a known gap and is written down in NOTES.md.

type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const DOH_URL = "https://cloudflare-dns.com/dns-query";
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

function parseIPv4(s: string): number[] | null {
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return null;
  const parts = s.split(".").map(Number);
  return parts.every((n) => n >= 0 && n <= 255) ? parts : null;
}

function parseIPv6(input: string): number[] | null {
  let s = input.split("%")[0];
  if (s.includes(".")) {
    const idx = s.lastIndexOf(":");
    const v4 = parseIPv4(s.slice(idx + 1));
    if (!v4) return null;
    s = `${s.slice(0, idx + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string) => (part === "" ? [] : part.split(":"));
  const head = toGroups(halves[0]);
  const tail = halves.length === 2 ? toGroups(halves[1]) : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

function isSpecialUseIPv4(p: number[]): boolean {
  const [a, b, c] = p;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function isSpecialUseIPv6(g: number[]): boolean {
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  if (zeros(0, 6)) return true; // ::, ::1 and the old IPv4-compatible range
  if (zeros(0, 5) && g[5] === 0xffff) {
    return isSpecialUseIPv4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]); // IPv4-mapped
  }
  if (g[0] === 0x64 && g[1] === 0xff9b) return true; // NAT64
  if (g[0] === 0x100 && zeros(1, 4)) return true; // discard-only
  if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0db8)) return true; // Teredo, documentation
  if (g[0] === 0x2002) return true; // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  return false;
}

// True when the text is an IP address that must never be fetched, and also when it is not a valid IP address.
export function isSpecialUseAddress(address: string): boolean {
  const v4 = parseIPv4(address);
  if (v4) return isSpecialUseIPv4(v4);
  const v6 = parseIPv6(address);
  if (v6) return isSpecialUseIPv6(v6);
  return true;
}

async function resolveAddresses(hostname: string, signal: AbortSignal): Promise<string[]> {
  const lookups = (["A", "AAAA"] as const).map(async (type) => {
    const res = await fetch(`${DOH_URL}?name=${encodeURIComponent(hostname)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      redirect: "manual",
      signal,
    });
    if (!res.ok) throw new Error(`CIMD fetch refused: DNS lookup for ${hostname} failed (${res.status}).`);
    const body = (await res.json()) as { Answer?: { type: number; data: string }[] };
    const wanted = type === "A" ? 1 : 28;
    return (body.Answer ?? []).filter((a) => a.type === wanted).map((a) => a.data);
  });
  return (await Promise.all(lookups)).flat();
}

export const fetchClientMetadataResource: Fetcher = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);

  if (url.protocol !== "https:") throw new Error("CIMD fetch refused: only https URLs are allowed.");
  if (url.username || url.password) throw new Error("CIMD fetch refused: credentials in the URL are not allowed.");
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") throw new Error("CIMD fetch refused: only GET and HEAD are allowed.");

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || /\.(localhost|local|internal)$/.test(host)) {
    throw new Error("CIMD fetch refused: local host names are not allowed.");
  }

  const isLiteral = parseIPv4(host) !== null || host.includes(":");
  const addresses = isLiteral ? [host] : await resolveAddresses(host, request.signal);
  if (addresses.length === 0) throw new Error(`CIMD fetch refused: ${host} did not resolve to any address.`);
  if (addresses.some(isSpecialUseAddress)) {
    throw new Error(`CIMD fetch refused: ${host} resolves to a private or special-use address.`);
  }

  const response = await fetch(request, { redirect: "manual" });
  if (REDIRECT_STATUSES.includes(response.status)) {
    await response.body?.cancel();
    throw new Error(`CIMD fetch refused: redirects are not followed (got ${response.status}).`);
  }
  return response; // 304 Not Modified passes through on purpose
};