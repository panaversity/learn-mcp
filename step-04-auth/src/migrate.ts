import { getMigrations } from "better-auth/db/migration";
import { createAuth } from "./auth";

// Temporary helper that creates the Better Auth tables in D1.
// It only answers on localhost, so the deployed Worker never exposes it.
export async function runAuthMigrations(request: Request, env: Env): Promise<Response> {
  const { hostname } = new URL(request.url);
  if (hostname !== "localhost" && hostname !== "127.0.0.1") {
    return new Response("Not found", { status: 404 });
  }
  const auth = createAuth(env);
  const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(auth.options);
  await runMigrations();
  return Response.json({
    created: toBeCreated.map((t) => t.table),
    added: toBeAdded.map((t) => t.table),
  });
}