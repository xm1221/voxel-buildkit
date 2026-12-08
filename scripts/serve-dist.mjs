#!/usr/bin/env node
/**
 * Tiny static server for the built panel.
 *
 * `vite preview` insists on the configured `base` and redirects `/` to
 * `/voxel-buildkit/`, which makes the tailnet mirror awkward to link to. This
 * serves the same files at both `/` and `/voxel-buildkit/`, so either URL works.
 *
 * Also correct about two things a naive static server gets wrong:
 *   - a missing asset returns 404, not index.html (an SPA fallback that answers
 *     200 text/html for a missing PNG makes "are textures present?" checks lie);
 *   - only real navigation requests get the SPA fallback.
 *
 * Zero dependencies. Node 22+.
 */

import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";

const ROOT = resolve(process.argv[3] ?? "apps/web/dist");
const PORT = Number(process.env.PORT ?? process.argv[2] ?? 4599);
const HOST = process.env.HOST ?? "127.0.0.1";
const BASE = "/voxel-buildkit";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  ".nbt": "application/octet-stream",
};

if (!existsSync(join(ROOT, "index.html"))) {
  console.error(`serve-dist: no index.html in ${ROOT} — run a build first`);
  process.exit(1);
}

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? HOST}`);
  let pathname = decodeURIComponent(url.pathname);

  // Serve the app at both the site root and the GitHub Pages sub-path.
  if (pathname === BASE || pathname.startsWith(`${BASE}/`)) {
    pathname = pathname.slice(BASE.length) || "/";
  }

  // Never let a crafted path escape the build directory.
  const safe = normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  let filePath = join(ROOT, safe);

  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    filePath = join(filePath, "index.html");
  }

  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    // A request for an asset that is not there must 404. Only extension-less
    // paths (a navigation) fall back to the SPA entry.
    const hasExtension = extname(pathname) !== "";
    if (hasExtension) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end(`404 ${pathname}\n`);
      return;
    }
    filePath = join(ROOT, "index.html");
  }

  const type = MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream";
  const immutable = filePath.includes(`${ROOT}/assets/`);
  response.writeHead(200, {
    "content-type": type,
    "content-length": statSync(filePath).size,
    "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
  });

  if (request.method === "HEAD") {
    response.end();
    return;
  }
  createReadStream(filePath).pipe(response);
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`serve-dist: ${ROOT}\n  http://${HOST}:${PORT}/  and  http://${HOST}:${PORT}${BASE}/\n`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
