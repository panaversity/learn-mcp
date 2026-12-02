/**
 * Builds every widget into one self-contained HTML page.
 *
 * Why a build step at all: an MCP App runs inside a sandboxed iframe whose
 * content security policy blocks scripts from other origins. So the page cannot
 * load React from a CDN. It has to arrive as one file with its JavaScript
 * already inside it. esbuild does that bundling here; the Worker only ever
 * serves the finished HTML as a `ui://` resource.
 *
 * Run it with `npm run build:widgets` (the dev, test, typecheck and deploy
 * scripts run it for you). Output goes to `widgets/dist/`, which is gitignored.
 */
import { build } from "esbuild";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const widgetsDir = join(root, "widgets");
const outDir = join(widgetsDir, "dist");

const css = await readFile(join(widgetsDir, "widgets.css"), "utf8");
const entries = (await readdir(widgetsDir))
  .filter((name) => name.endsWith(".tsx") && !name.startsWith("_"))
  .sort();

if (entries.length === 0) {
  console.error("No widgets found in widgets/*.tsx");
  process.exit(1);
}

await mkdir(outDir, { recursive: true });

for (const entry of entries) {
  const name = entry.replace(/\.tsx$/, "");

  const result = await build({
    entryPoints: [join(widgetsDir, entry)],
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    target: "es2020",
    jsx: "automatic",
    minify: true,
    legalComments: "none",
    // React reads this to decide between development and production builds.
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "warning",
  });

  const script = result.outputFiles[0].text
    // A literal </script> inside the bundle would close the tag early.
    .replace(/<\/script/gi, "<\\/script");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="color-scheme" content="light dark" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${name}</title>
<style>${css}</style>
</head>
<body>
<div id="root"></div>
<script>${script}</script>
</body>
</html>
`;

  await writeFile(join(outDir, `${name}.html`), html);
  console.log(`widgets/dist/${name}.html  ${(html.length / 1024).toFixed(0)} KB`);
}
