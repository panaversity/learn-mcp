import { OAuthError, OAuthErrorCode } from "@modelcontextprotocol/server";
import type { AuthInfo, OAuthTokenVerifier } from "@modelcontextprotocol/server";

// Step 16: TOKEN HARDENING. A remote MCP server is an OAuth 2.0 Resource Server.
// Every request's token must be checked for ISSUER, AUDIENCE (this server
// only!) and EXPIRY — and a user's token is NEVER passed on to another service.
// See MCP "Authorization security considerations" (token audience, no token
// passthrough) and lesson 18.6.
//
// This module implements a fail-closed JWT access-token verifier (HS256 shared
// secret). Production deployments should verify RS256 against the authorization
// server's JWKS; the checks that matter (iss/aud/exp/nbf, constant-time
// signature check, no passthrough) are identical. The pure functions here are
// what the tests exercise.

export interface JwtVerificationConfig {
  /** Required `iss` claim. Exact match. */
  issuer: string;
  /** Required `aud`. Accepted if this value appears in `aud` (string or array). */
  audience: string;
  /** Shared secret for HS256. */
  secret: string;
  /** Clock skew tolerance in seconds. Default 0 (fail closed). */
  clockSkewSeconds?: number;
  /** `scp`/`scope` claims are surfaced as scopes. */
  scopeClaims?: string[];
}

export class TokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenError";
  }
}

// --- base64url --------------------------------------------------------------

function base64UrlDecode(input: string): Uint8Array {
  const pad = input.length % 4 === 0 ? "" : "=".repeat(4 - (input.length % 4));
  const base64 = (input + pad).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function base64UrlDecodeToString(input: string): string {
  return new TextDecoder().decode(base64UrlDecode(input));
}

// --- constant-time compare --------------------------------------------------

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  // Length differences still do work; never short-circuit on first byte.
  const len = Math.max(a.length, b.length);
  let diff = a.length === b.length ? 0 : 1;
  for (let i = 0; i < len; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

// --- claims -----------------------------------------------------------------

export interface JwtClaims {
  iss?: unknown;
  aud?: unknown;
  sub?: unknown;
  exp?: unknown;
  nbf?: unknown;
  iat?: unknown;
  scope?: unknown;
  scp?: unknown;
  client_id?: unknown;
  org_id?: unknown;
  orgId?: unknown;
  tenant_id?: unknown;
  roles?: unknown;
  [k: string]: unknown;
}

function audienceMatches(aud: unknown, expected: string): boolean {
  if (typeof aud === "string") return aud === expected;
  if (Array.isArray(aud)) return aud.some((a) => typeof a === "string" && a === expected);
  return false;
}

function scopesFromClaims(claims: JwtClaims, scopeClaims: string[]): string[] {
  const out = new Set<string>();
  for (const key of scopeClaims) {
    const value = claims[key];
    if (typeof value === "string") for (const s of value.split(/\s+/)) if (s) out.add(s);
    if (Array.isArray(value)) for (const v of value) if (typeof v === "string" && v) out.add(v);
  }
  return [...out];
}

/**
 * Verify an HS256 JWT access token, fail-closed. Returns verified claims or throws TokenError.
 * `nowSeconds` is injectable for tests. Everything is checked; nothing is assumed.
 */
export async function verifyJwtAccessToken(token: string, config: JwtVerificationConfig, nowSeconds?: number): Promise<JwtClaims> {
  const now = nowSeconds ?? Math.floor(Date.now() / 1000);
  const skew = config.clockSkewSeconds ?? 0;

  const parts = token.split(".");
  if (parts.length !== 3) throw new TokenError("Token is not a well-formed JWT.");
  const [headerB64, payloadB64, signatureB64] = parts as [string, string, string];

  // Parse header; reject anything that isn't HS256 (alg confusion defense).
  let header: Record<string, unknown>;
  try {
    header = JSON.parse(base64UrlDecodeToString(headerB64)) as Record<string, unknown>;
  } catch {
    throw new TokenError("Token header is not valid base64url JSON.");
  }
  if (header.alg !== "HS256") throw new TokenError(`Unsupported alg '${String(header.alg)}'; only HS256.`);
  if (header.typ !== undefined && header.typ !== "JWT" && header.typ !== "at+jwt") throw new TokenError("Unexpected token type.");

  // Verify signature over `${headerB64}.${payloadB64}` in constant time.
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(config.secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  let signature: Uint8Array;
  try {
    signature = base64UrlDecode(signatureB64);
  } catch {
    throw new TokenError("Token signature is not valid base64url.");
  }
  const valid = await crypto.subtle.verify("HMAC", key, signature, signingInput);
  if (!valid) throw new TokenError("Token signature is invalid.");

  let claims: JwtClaims;
  try {
    claims = JSON.parse(base64UrlDecodeToString(payloadB64)) as JwtClaims;
  } catch {
    throw new TokenError("Token payload is not valid base64url JSON.");
  }

  // ISSUER: exact match, required.
  if (typeof claims.iss !== "string" || claims.iss !== config.issuer) throw new TokenError("Token issuer does not match.");

  // AUDIENCE: this server only. A token minted for another service is refused.
  if (!audienceMatches(claims.aud, config.audience)) throw new TokenError("Token audience does not include this server.");

  // EXPIRY: required; fail closed. nbf checked too.
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) throw new TokenError("Token has no expiry.");
  if (now > claims.exp + skew) throw new TokenError("Token is expired.");
  if (typeof claims.nbf === "number" && now + skew < claims.nbf) throw new TokenError("Token is not yet valid.");

  return claims;
}

/** MCP SDK v2 `OAuthTokenVerifier`: verify a raw bearer token, return `AuthInfo`. Throws `OAuthError` InvalidToken. */
export function hmacJwtVerifier(config: JwtVerificationConfig): OAuthTokenVerifier {
  const scopeClaims = config.scopeClaims ?? ["scope", "scp"];
  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      let claims: JwtClaims;
      try {
        claims = await verifyJwtAccessToken(token, { ...config, scopeClaims });
      } catch (err) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, err instanceof Error ? err.message : "invalid_token");
      }
      const extra: Record<string, unknown> = {};
      const org = claims.org_id ?? claims.orgId ?? claims.tenant_id;
      if (typeof org === "string" && org) extra.orgId = org;
      if (typeof claims.sub === "string" && claims.sub) extra.userId = claims.sub;
      if (Array.isArray(claims.roles)) extra.roles = claims.roles;
      const scopes = scopesFromClaims(claims, scopeClaims);
      return {
        token,
        clientId: typeof claims.client_id === "string" ? claims.client_id : "unknown",
        scopes,
        expiresAt: typeof claims.exp === "number" ? claims.exp : undefined,
        // RFC 8707: the resource this token was minted for. `verifyBearerToken`
        // compares it with `expectedResource`.
        resource: new URL(config.audience),
        extra,
      };
    },
  };
}

// NO TOKEN PASSTHROUGH. We verify the caller's token and, for any upstream
// call, use THIS server's own credentials. The inbound `Authorization` header is
// never forwarded. Grep-able rule: nothing in this codebase sends `authorization`
// to another origin. See SECURITY.md.
