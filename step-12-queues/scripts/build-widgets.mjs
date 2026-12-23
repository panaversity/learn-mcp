// Builds every widget in widgets/<name>/ into ONE self-contained HTML file,
// dist/widgets/<name>.html, with its JavaScript and CSS inlined.
//
// Why one file per widget: the host renders a widget in a sandboxed iframe
// whose Content Security Policy blocks scripts from other origins by default,
// so the page must not load anything from a CDN or from our Worker. The
// Worker imports these files as text (wrangler's default rule for .html)
// and serves each one as a ui:// resource (src/widgets/index.ts).
//
// Usage: npm run build:widgets   (dev, test and deploy run it first)
import { readdir, rename, rm, mkdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

const root = resolve(import.meta.dirname, "..");
const widgetsDir = join(root, "widgets");
const outDir = join(root, "dist", "widgets");

// A widget is any folder in widgets/ with an index.html (shared/ has none).
const names = [];
for (const entry of await readdir(widgetsDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const html = await stat(join(widgetsDir, entry.name, "index.html")).catch(() => null);
  if (html) names.push(entry.name);
}

// Replace each file in place (never empty the folder first), so a running
// `wrangler dev` or widget preview never sees the widgets missing mid-build.
await mkdir(outDir, { recursive: true });
for (const file of await readdir(outDir)) {
  if (!names.includes(file.replace(/\.html$/, ""))) await rm(join(outDir, file), { force: true });
}

// One Vite build per widget: vite-plugin-singlefile can only inline a build
// with a single entry point.
for (const name of names) {
  const tmp = join(root, "dist", ".widget-build", name);
  await build({
    root: join(widgetsDir, name),
    logLevel: "warn",
    plugins: [react(), viteSingleFile()],
    build: { outDir: tmp, emptyOutDir: true, sourcemap: false },
  });
  await rename(join(tmp, "index.html"), join(outDir, `${name}.html`));
  const { size } = await stat(join(outDir, `${name}.html`));
  console.log(`widget ${name}: dist/widgets/${name}.html (${(size / 1024).toFixed(1)} KB)`);
}
await rm(join(root, "dist", ".widget-build"), { recursive: true, force: true });
