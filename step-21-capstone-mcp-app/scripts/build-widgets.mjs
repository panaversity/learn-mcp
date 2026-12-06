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

// `--preview` writes a second copy of each page with a sample payload injected,
// so a layout can be checked in a browser without connecting a chat host. The
// deployed Worker imports the plain pages above and never these.
if (process.argv.includes("--preview")) {
  const previewDir = join(outDir, "preview");
  const fixtures = (await import("./widget-fixtures.mjs")).default;
  await mkdir(previewDir, { recursive: true });

  const links = [];
  for (const [name, payload] of Object.entries(fixtures)) {
    const plain = await readFile(join(outDir, `${name}.html`), "utf8");
    // A chat panel is about 380 px wide, so the preview is squeezed to that
    // width: a layout that only works on a desktop is exactly what we are
    // checking for.
    const injected = plain
      .replace(
        "</head>",
        "<style>body{padding:8px}#root{max-width:340px;margin:0 auto}</style></head>",
      )
      .replace(
        '<div id="root"></div>',
        `<div id="root"></div>\n<script>window.__STOCKROOM_PREVIEW__ = ${JSON.stringify(payload).replace(/</g, "\\u003c")};</script>`,
      );
    await writeFile(join(previewDir, `${name}.html`), injected);
    links.push(`<li><a href="/${name}.html">${name}</a></li>`);
  }

  await writeFile(
    join(previewDir, "index.html"),
    `<!doctype html><html lang="en"><head><meta charset="utf-8" /><title>Widget previews</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:40rem;margin:10vh auto;padding:0 1.5rem}a{color:#2563eb}</style>
</head><body><h1>Widget previews</h1><p>Sample data, no chat host. Open one page at a time at about 720 px wide.</p><ul>${links.join("")}</ul></body></html>`,
  );
  console.log(`\nPreview pages: widgets/dist/preview/ (${links.length} pages + index.html)`);
}
