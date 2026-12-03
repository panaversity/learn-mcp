import { existsSync } from "node:fs";
import { builtinModules } from "node:module";
import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

const NODE_BUILTINS = builtinModules.filter((name) => !name.includes("/"));

// @cloudflare/vitest-plugin reads CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_
// STRING_HYPERDRIVE from real process.env, not from .dev.vars the way
// `wrangler dev` does - confirmed by testing: a line in .dev.vars alone
// wasn't enough, only `export`ing it first worked. Loading .dev.vars
// here means `npm test` works the same way without a manual export.
if (existsSync(".dev.vars")) {
  process.loadEnvFile(".dev.vars");
}

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Tests embed with the deterministic test embedder (src/embed.ts),
      // not the real bge-m3 model - no network call and no Workers AI
      // usage. Workers AI has no local simulator at all (unlike KV, D1
      // or Hyperdrive), so the plugin's default remoteBindings: true
      // would otherwise try to open a real, authenticated proxy session
      // to Cloudflare for the AI binding just to start the test runner,
      // even though EMBEDDER=test means the Worker's own code never
      // calls it. Disabling that for tests is what actually lets `npm
      // test` run without Cloudflare credentials.
      remoteBindings: false,
      miniflare: { bindings: { EMBEDDER: "test" } },
    }),
  ],
  // pg's CommonJS dynamic require() (require('./client') inside its own
  // index.js) isn't something @cloudflare/vitest-plugin's module loader
  // resolves on its own - Cloudflare's own known-issues page documents
  // this exact fix: pre-bundle the dependency instead of loading it as-is.
  test: {
    deps: {
      optimizer: {
        ssr: {
          enabled: true,
          include: ["pg"],
          // Vite's own pre-bundle step for `pg` walks into every Node
          // built-in pg or its transitive deps (pgpass, split2) touch -
          // fs, crypto, dns, and more - and fails trying to resolve
          // them itself, outside the Workers runtime that actually
          // supplies them via nodejs_compat. Excluding the whole set
          // (node:module's own builtinModules list) from the bundling
          // step lets it leave them alone and trust the runtime.
          exclude: NODE_BUILTINS,
        },
      },
    },
  },
});
