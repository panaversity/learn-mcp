import { betterAuth } from "better-auth";
import { createAuthOptions } from "./auth-options";

/**
 * One Better Auth instance per Worker instance per origin.
 *
 * The options live in auth-options.ts; this file only supplies the three things
 * that come from the running Worker: its D1 binding, its public origin and the
 * signing secret.
 */
/** The real instance type, plugins included, so `auth.api.*` is fully typed. */
export type Auth = ReturnType<typeof createAuth>;

/**
 * The secret is a Worker secret, so it is not in wrangler.jsonc and
 * `wrangler types` cannot generate it. This keeps it typed without putting a
 * value anywhere in the repo.
 */
export type AuthEnv = Env & { BETTER_AUTH_SECRET?: string };

// Bindings are constant for the life of a Worker instance, so caching the
// instance is safe and keeps the signing keys and the JWKS cache in memory.
const instances = new WeakMap<object, Map<string, Auth>>();

export class AuthSetupError extends Error {}

function createAuth(env: AuthEnv, baseURL: string) {
  if (!env.BETTER_AUTH_SECRET) {
    throw new AuthSetupError(
      "BETTER_AUTH_SECRET is not set. Run `npx wrangler secret put BETTER_AUTH_SECRET` for the deployed Worker, or add it to .dev.vars for local development.",
    );
  }

  return betterAuth(
    createAuthOptions({
      baseURL,
      secret: env.BETTER_AUTH_SECRET,
      database: env.DB,
    }),
  );
}

/**
 * BETTER_AUTH_URL wins when it is set, so a deployment behind a custom domain
 * can name itself. Otherwise the URL the request arrived on is used, which is
 * already the right answer on workers.dev.
 */
export function getAuth(env: AuthEnv, requestURL: string): Auth {
  const origin = (env.BETTER_AUTH_URL ?? new URL(requestURL).origin).replace(/\/$/, "");

  let perEnv = instances.get(env);
  if (!perEnv) {
    perEnv = new Map();
    instances.set(env, perEnv);
  }

  const cached = perEnv.get(origin);
  if (cached) return cached;

  const auth = createAuth(env, origin);
  perEnv.set(origin, auth);
  return auth;
}
