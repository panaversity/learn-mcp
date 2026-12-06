#!/usr/bin/env node
/**
 * Serve the widget previews on http://127.0.0.1:4310.
 *
 *   npm run preview:widgets
 *
 * `build:widgets --preview` writes widgets/dist/preview/*.html with a sample
 * payload injected, and this server hands them to a browser so a layout change
 * can be seen without a chat. Nothing here ships: the deployed Worker serves only
 * the plain pages from widgets/dist/.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";

const root = resolve("widgets/dist/preview");
const port = Number(process.env.PORT ?? 4310);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const requested = url.pathname === "/" ? "/index.html" : url.pathname;
  // Resolve inside root only: a preview server should not read the repository.
  const path = join(root, normalize(requested).replace(/^(\.\.[/\\])+/, ""));

  try {
    const body = await readFile(path);
    response.writeHead(200, {
      "content-type": TYPES[extname(path)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(body);
  } catch {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Widget previews: http://127.0.0.1:${port}/`);
  console.log("Pages: stock-table.html, reorder-form.html, po-card.html, inventory-dashboard.html");
});
