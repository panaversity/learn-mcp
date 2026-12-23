import { betterAuth } from "better-auth";
import { authOptions } from "./options.js";

export interface AuthEnv {
  AUTH_DB: D1Database;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  BETTER_AUTH_TRUSTED_ORIGINS?: string;
}

export async function membershipsOf(db: D1Database, userId: string) {
  const { results } = await db.prepare(`SELECT organizationId, role FROM member WHERE userId = ? ORDER BY createdAt ASC`).bind(userId).all<{ organizationId: string; role: string }>();
  return results;
}

export function getBaseURL(env: AuthEnv, request?: Request): string {
  if (env.BETTER_AUTH_URL) return env.BETTER_AUTH_URL.replace(/\/$/, "");
  if (request) return new URL(request.url).origin;
  return "http://127.0.0.1:8787";
}

export function createAuth(env: AuthEnv, request?: Request) {
  const baseURL = getBaseURL(env, request);
  const trusted = (env.BETTER_AUTH_TRUSTED_ORIGINS ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  return betterAuth({
    ...authOptions({ baseURL, membershipsOf: (userId) => membershipsOf(env.AUTH_DB, userId) }),
    trustedOrigins: [new URL(baseURL).origin, ...trusted],
    database: env.AUTH_DB,
    secret: env.BETTER_AUTH_SECRET,
  });
}

export type AppAuth = ReturnType<typeof createAuth>;
