import { OAuthAuthorizationServer, type OAuthAuthorizationServerOptions, type EmaOptions, type EmaTrustedIssuer, type EmaIdJagClaims, type ClientInfo } from "@cloudflare/workers-oauth-provider";
import type { KVNamespace, D1Database, ExecutionContext } from "@cloudflare/workers-types";

export interface AuthEnv {
  OAUTH_KV: KVNamespace;
  AUTH_DB: D1Database;
  OAUTH_SECRET: string;
  NEON_DB_URL?: string;
}

export interface AuthProps {
  userId: string;
  organizationId: string;
  role: string;
  email: string;
}

function getHtml(content: string) {
  return new Response(content, {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

async function getUserFromSession(sessionId: string, db: D1Database): Promise<AuthProps | null> {
  const result = await db.prepare(`
    SELECT s.user_id, u.email, u.role, u.organization_id
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.id = ?
  `).bind(sessionId).first();

  if (!result) return null;

  return {
    userId: result.user_id as string,
    email: result.email as string,
    role: (result.role as string) || "member",
    organizationId: (result.organization_id as string) || `personal-${result.user_id}`,
  };
}

async function validateCredentials(email: string, password: string, db: D1Database): Promise<AuthProps | null> {
  const result = await db.prepare(`
    SELECT id, email, role, organization_id, password_hash
    FROM users
    WHERE email = ?
  `).bind(email).first();

  if (!result) return null;

  // In production, use proper password hashing (bcrypt, argon2)
  // For this demo, we'll do a simple check
  const isValid = password === "demo123" || result.password_hash === password;
  if (!isValid) return null;

  return {
    userId: result.id as string,
    email: result.email as string,
    role: (result.role as string) || "member",
    organizationId: (result.organization_id as string) || `personal-${result.id}`,
  };
}

async function createSession(userId: string, db: D1Database): Promise<string> {
  const sessionId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

  await db.prepare(`
    INSERT INTO sessions (id, user_id, expires_at)
    VALUES (?, ?, ?)
  `).bind(sessionId, userId, expiresAt).run();

  return sessionId;
}

async function deleteSession(sessionId: string, db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE id = ?").bind(sessionId).run();
}

// --- Enterprise-Managed Authorization (EMA/ID-JAG) ---
// Allows companies to configure their own OIDC/SAML identity providers.
// Staff sign in with their company accounts via ID-JAG assertions (RFC 7523 JWT Bearer grant).
// The assertion is validated against the IdP's published JWKS, issuer, audience, and expiry.
// Then we map the subject (and email) to a local user/company and issue our own token.

interface TenantIdpConfig {
  issuer: string;
  jwksUri: string;
  organizationId: string;
}

async function getTenantIdpConfig(issuer: string, env: AuthEnv): Promise<TenantIdpConfig | null> {
  // Look up tenant's configured IdP by issuer
  // In production, this would be stored in D1/KV per organization
  const result = await env.AUTH_DB.prepare(`
    SELECT issuer, jwks_uri, organization_id
    FROM tenant_idp_configs
    WHERE issuer = ?
  `).bind(issuer).first();

  if (!result) return null;

  return {
    issuer: result.issuer as string,
    jwksUri: result.jwks_uri as string,
    organizationId: result.organization_id as string,
  };
}

async function findOrCreateUserFromIdJag(claims: EmaIdJagClaims, tenantConfig: TenantIdpConfig, env: AuthEnv): Promise<AuthProps> {
  const subject = claims.sub;
  const email = claims.email || `${subject}@${tenantConfig.organizationId}.local`;

  // Look up existing user by email within the tenant's organization
  let result = await env.AUTH_DB.prepare(`
    SELECT id, email, role, organization_id
    FROM users
    WHERE email = ? AND organization_id = ?
  `).bind(email, tenantConfig.organizationId).first();

  let userId: string;
  if (result) {
    userId = result.id as string;
  } else {
    // Create new user (just-in-time provisioning)
    userId = crypto.randomUUID();
    await env.AUTH_DB.prepare(`
      INSERT INTO users (id, email, role, organization_id, password_hash)
      VALUES (?, ?, ?, ?, '')
    `).bind(userId, email, "member", tenantConfig.organizationId).run();
  }

  return {
    userId,
    email,
    role: (result?.role as string) || "member",
    organizationId: tenantConfig.organizationId,
  };
}

const emaOptions: EmaOptions<AuthEnv> = {
  // Dynamic resolver: look up trusted issuer config per tenant
  trustedIssuers: async ({ iss, env }) => {
    const config = await getTenantIdpConfig(iss, env);
    if (!config) return null;

    return {
      issuer: config.issuer,
      jwksUri: config.jwksUri,
      // Audience defaults to this AS's issuer
      audience: "https://learn-mcp-step-05.sas4211.workers.dev",
      algorithms: ["RS256"], // Could be configured per-tenant
    } satisfies EmaTrustedIssuer;
  },

  // Map validated ID-JAG claims to local user + token props
  mapClaims: async ({ claims, clientInfo, resource, requestedScope, env }) => {
    // Look up tenant's IdP config to get organizationId
    const tenantConfig = await getTenantIdpConfig(claims.iss, env);
    if (!tenantConfig) {
      console.warn(`EMA: No tenant config for issuer ${claims.iss}`);
      return null;
    }

    // Find or create user from ID-JAG subject/email
    const user = await findOrCreateUserFromIdJag(claims, tenantConfig, env);

    // Create session for this user (for subsequent authorization code flows)
    const sessionId = await createSession(user.userId, env.AUTH_DB);

    return {
      userId: user.userId,
      scope: requestedScope,
      metadata: {
        enterprise: true,
        idpIssuer: claims.iss,
        idpSubject: claims.sub,
        clientId: clientInfo.clientId,
      },
      props: {
        userId: user.userId,
        organizationId: user.organizationId,
        role: user.role,
        email: user.email,
        enterprise: true,
        sessionId, // For cookie-based subsequent logins
      },
      accessTokenTTL: 3600, // 1 hour access tokens
    };
  },

  // Security defaults
  jwksCacheTtlSeconds: 300,
  clockSkewSeconds: 60,
  maxAssertionLifetimeSeconds: 300,
  allowPublicClients: true, // Allow CIMD-registered public clients to use EMA
};

export function createAuthServer(env: AuthEnv): OAuthAuthorizationServer<AuthEnv> {
  const options: OAuthAuthorizationServerOptions<AuthEnv> = {
    issuer: "https://learn-mcp-step-05.sas4211.workers.dev",
    scopesSupported: ["mcp:read", "mcp:write", "offline_access"],
    clientIdMetadataDocumentEnabled: true,
    resources: ["https://learn-mcp-step-05.sas4211.workers.dev/mcp"],
    enterpriseManagedAuthorization: emaOptions,
    // Enable client registration endpoint
    clientRegistrationEndpoint: "/oauth/register",
    // Allow public clients to register
    disallowPublicClientRegistration: false,
    // Allow CIMD URLs - the server will fetch and validate them
    clientIdMetadataDocumentFallback: true,
  };

  const server = new OAuthAuthorizationServer(options);

  return server;
}

export type AuthServer = ReturnType<typeof createAuthServer>;