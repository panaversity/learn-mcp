import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [cloudflare()],
  // Avoid two copies of Zod in the workerd bundle (ZodLazy is not a constructor, code 10021);
  // @modelcontextprotocol/core@2.4.0 uses z.lazy + zod/v4. Mirrors `alias` in wrangler.jsonc (same fix as step 4).
  resolve: { alias: { "zod/v4": "zod" } },
});
