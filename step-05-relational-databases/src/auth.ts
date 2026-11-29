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
 *
 * Built per request on purpose. Better Auth creates its context lazily (a
 * promise on `auth.$context`) the first time it is used, and Workers refuse to
 * settle a promise from a request that has already ended: caching the instance
 * makes the second request await the first request's promise and fail with
 * "cross-request promise resolution". Building it per request is cheap; the
 * bindings are already there.
 */
export function getAuth(env: AuthEnv, requestURL: string): Auth {
  const origin = (env.BETTER_AUTH_URL ?? new URL(requestURL).origin).replace(/\/$/, "");
  return createAuth(env, origin);
}
