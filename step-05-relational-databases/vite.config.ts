import { defineConfig, type Plugin } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

// `@cloudflare/vite-plugin` emits a `.dev.vars` asset into build output for preview-time
// local-dev secrets. Local secret files must never be copied into distributable output.
// Source `.dev.vars` is left untouched; only emitted copies in `dist/` are removed.
const blockDevVarsCopy = (): Plugin => ({
  name: "block-dev-vars-copy",
  apply: "build",
  enforce: "post",
  generateBundle(_options, bundle) {
    for (const fileName of Object.keys(bundle)) {
      if (fileName === ".dev.vars" || fileName.startsWith(".dev.vars.")) {
        delete bundle[fileName];
      }
    }
  },
});

export default defineConfig({
  plugins: [cloudflare(), blockDevVarsCopy()],
});
