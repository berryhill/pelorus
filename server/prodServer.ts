/**
 * Production Kubernetes HTTP server for Pelorus (`hosted-web` mode).
 *
 * Serves:
 * - `/healthz` — Kubernetes liveness & readiness probe
 * - `/api/runtime` — Announces `hosted-web` session-only mode (no user accounts)
 * - `/api/catalog/v1/bundle.json` & `/api/catalog/v1/spots.geojson` — Shared marine catalog
 *   consumed by both web sessions and downloaded local Pelorus instances
 * - Static compiled SPA assets from `dist/` with strict security headers
 *
 * Zero user accounts, zero user database, zero host CLI AI execution in hosted mode.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { createCatalogMiddleware, getCatalogSummary } from "./catalogApi.js";

const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST ?? "0.0.0.0";
const DIST_DIR = resolve(process.env.PELORUS_DIST_DIR ?? join(process.cwd(), "dist"));
const RUNTIME_MODE = process.env.PELORUS_RUNTIME_MODE === "local" ? "local" : "hosted-web";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const catalogMiddleware = createCatalogMiddleware({
  mode: RUNTIME_MODE,
  aiEnabled: false,
  upstreamCatalogUrl: process.env.PELORUS_PUBLIC_URL
    ? `${process.env.PELORUS_PUBLIC_URL.replace(/\/+$/, "")}/api/catalog/v1/bundle.json`
    : undefined,
});

function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
}

function serveStaticFile(req: IncomingMessage, res: ServerResponse): void {
  const rawPath = (req.url ?? "/").split("?")[0];

  // Never fall through `/api/*` to SPA HTML
  if (rawPath.startsWith("/api/")) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "Not found", mode: RUNTIME_MODE }));
    return;
  }

  let relPath = rawPath === "/" ? "/index.html" : rawPath;
  try {
    relPath = decodeURIComponent(relPath);
  } catch {
    res.statusCode = 400;
    res.end("Bad request");
    return;
  }

  const safeRel = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
  let fullPath = join(DIST_DIR, safeRel);

  // SPA fallback to index.html for extensionless client routes
  if (!existsSync(fullPath) || statSync(fullPath).isDirectory()) {
    if (extname(safeRel)) {
      res.statusCode = 404;
      res.end("Not found");
      return;
    }
    fullPath = join(DIST_DIR, "index.html");
  }

  if (!fullPath.startsWith(DIST_DIR) || !existsSync(fullPath)) {
    res.statusCode = 404;
    res.end("Not found");
    return;
  }

  const ext = extname(fullPath).toLowerCase();
  const mime = MIME_TYPES[ext] ?? "application/octet-stream";
  const isHashedAsset = safeRel.startsWith("/assets/") || safeRel.startsWith("assets/");

  res.statusCode = 200;
  res.setHeader("Content-Type", mime);
  res.setHeader(
    "Cache-Control",
    isHashedAsset ? "public, max-age=31536000, immutable" : "no-cache",
  );
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(readFileSync(fullPath));
}

const server = createServer((req, res) => {
  setSecurityHeaders(res);
  catalogMiddleware(req, res, () => serveStaticFile(req, res));
});

server.listen(PORT, HOST, () => {
  const { spotCount, regionCount, sha256 } = getCatalogSummary();
  console.log(
    `[pelorus] listening on http://${HOST}:${PORT} | mode=${RUNTIME_MODE} | spots=${spotCount} | regions=${regionCount} | catalog=${sha256.slice(0, 12)}`,
  );
});

process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
});
