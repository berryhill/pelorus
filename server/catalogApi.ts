/**
 * Authoritative Pelorus Marine Catalog & Runtime API middleware.
 * Mounted in BOTH Vite dev (`mode: "local"`) and the k8s production server (`mode: "hosted-web"`).
 *
 * Design:
 * - Zero user accounts, zero PII, zero server-side user persistence.
 * - Serves the shared, growing verified regional dataset (`/api/catalog/v1/bundle.json` & `.geojson`)
 *   backed by MongoDB in Kubernetes (or in-memory in local dev) with ETag + CORS so downloaded
 *   local Pelorus instances automatically sync fresh ramps, marinas & anchorages from the server
 *   while keeping personal routes/spots 100% local.
 * - Authenticated ingestion endpoints (`POST /api/catalog/v1/spots`, `DELETE /api/catalog/v1/spots/:id`,
 *   `POST /api/catalog/v1/refresh`) let crawlers/maintainers push live verified spots into MongoDB
 *   without rebuilding or redeploying the container.
 */

import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createMemoryCatalogStore,
  type CatalogStorageBackend,
  type CatalogStore,
} from "./catalogStore.js";

export type PelorusRuntimeMode = "hosted-web" | "local";

export interface RuntimeInfoPayload {
  readonly mode: PelorusRuntimeMode;
  readonly storage: CatalogStorageBackend;
  readonly sessionOnly: boolean;
  readonly accountsEnabled: false;
  readonly aiEnabled: boolean;
  readonly catalogEndpoint: string;
  readonly upstreamCatalogUrl: string;
  readonly repoUrl: string;
  readonly spotCount: number;
  readonly regionCount: number;
  readonly catalogSha256: string;
}

export interface CatalogMiddlewareOptions {
  readonly mode: PelorusRuntimeMode;
  readonly aiEnabled: boolean;
  readonly upstreamCatalogUrl?: string;
  readonly store?: CatalogStore;
  readonly adminToken?: string;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB max batch upsert

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("Payload too large (max 2 MiB)"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function isAuthorizedAdmin(req: IncomingMessage, expectedToken: string): boolean {
  if (!expectedToken) return false;
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
  const supplied = authHeader.slice("Bearer ".length).trim();
  const a = Buffer.from(supplied, "utf8");
  const b = Buffer.from(expectedToken, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

export function createCatalogMiddleware(options: CatalogMiddlewareOptions) {
  const store: CatalogStore = options.store ?? createMemoryCatalogStore();
  const adminToken = (options.adminToken ?? process.env.PELORUS_ADMIN_TOKEN ?? "").trim();
  const defaultUpstream = (
    options.upstreamCatalogUrl ??
    process.env.PELORUS_UPSTREAM_CATALOG_URL ??
    "https://pelorus.172.233.132.209.sslip.io/api/catalog/v1/bundle.json"
  ).trim();

  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const urlPath = (req.url ?? "").split("?")[0];
    const method = req.method ?? "GET";

    if (urlPath === "/healthz" && (method === "GET" || method === "HEAD")) {
      const snap = store.getSnapshot();
      const healthy = snap.storage === "memory" || snap.mongoConnected;
      res.statusCode = healthy ? 200 : 503;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      if (method === "HEAD") {
        res.end();
        return;
      }
      res.end(
        JSON.stringify({
          ok: healthy,
          service: "pelorus",
          mode: options.mode,
          storage: snap.storage,
          mongoConnected: snap.mongoConnected,
          spots: snap.spots.length,
          regions: snap.regions.length,
          catalogSha256: snap.sha256.slice(0, 16),
        }),
      );
      return;
    }

    if (urlPath === "/api/runtime" && method === "GET") {
      const snap = store.getSnapshot();
      const payload: RuntimeInfoPayload = {
        mode: options.mode,
        storage: snap.storage,
        sessionOnly: options.mode === "hosted-web",
        accountsEnabled: false,
        aiEnabled: options.aiEnabled,
        catalogEndpoint: "/api/catalog/v1/bundle.json",
        upstreamCatalogUrl: defaultUpstream,
        repoUrl: "https://github.com/berryhill/pelorus",
        spotCount: snap.spots.length,
        regionCount: snap.regions.length,
        catalogSha256: snap.sha256,
      };
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache");
      res.end(JSON.stringify(payload));
      return;
    }

    if (urlPath === "/api/catalog/v1/bundle.json" && (method === "GET" || method === "HEAD" || method === "OPTIONS")) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "If-None-Match");
      if (method === "OPTIONS") {
        res.statusCode = 204;
        res.end();
        return;
      }
      const snap = store.getSnapshot();
      const etag = `"${snap.sha256.slice(0, 24)}"`;
      res.setHeader("ETag", etag);
      res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (req.headers["if-none-match"] === etag) {
        res.statusCode = 304;
        res.end();
        return;
      }
      res.statusCode = 200;
      res.end(method === "HEAD" ? undefined : snap.bundleJson);
      return;
    }

    if (urlPath === "/api/catalog/v1/spots.geojson" && (method === "GET" || method === "HEAD" || method === "OPTIONS")) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
      if (method === "OPTIONS") {
        res.statusCode = 204;
        res.end();
        return;
      }
      const snap = store.getSnapshot();
      res.setHeader("ETag", `"geo-${snap.sha256.slice(0, 24)}"`);
      res.setHeader("Cache-Control", "public, max-age=300");
      res.setHeader("Content-Type", "application/geo+json; charset=utf-8");
      res.statusCode = 200;
      res.end(method === "HEAD" ? undefined : snap.geoJson);
      return;
    }

    // Authenticated catalog ingestion & cache refresh endpoints (never writable anonymously)
    if (urlPath === "/api/catalog/v1/spots" && method === "POST") {
      if (!adminToken) {
        sendJson(res, 403, { error: "Catalog writes disabled (PELORUS_ADMIN_TOKEN not configured)" });
        return;
      }
      if (!isAuthorizedAdmin(req, adminToken)) {
        sendJson(res, 401, { error: "Unauthorized" });
        return;
      }
      void readJsonBody(req)
        .then(async body => {
          const rawList =
            body && typeof body === "object" && !Array.isArray(body) && Array.isArray((body as { spots?: unknown }).spots)
              ? (body as { spots: unknown[] }).spots
              : Array.isArray(body)
                ? body
                : [body];
          const result = await store.upsertSpots(rawList as never);
          sendJson(res, 200, { ok: true, storage: store.storage, ...result });
        })
        .catch(err => {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "Failed upserting spots" });
        });
      return;
    }

    if (urlPath.startsWith("/api/catalog/v1/spots/") && method === "DELETE") {
      if (!adminToken) {
        sendJson(res, 403, { error: "Catalog writes disabled (PELORUS_ADMIN_TOKEN not configured)" });
        return;
      }
      if (!isAuthorizedAdmin(req, adminToken)) {
        sendJson(res, 401, { error: "Unauthorized" });
        return;
      }
      const spotId = decodeURIComponent(urlPath.slice("/api/catalog/v1/spots/".length)).trim();
      if (!spotId) {
        sendJson(res, 400, { error: "Missing spot id" });
        return;
      }
      void store
        .deleteSpot(spotId)
        .then(result => sendJson(res, 200, { ok: true, storage: store.storage, ...result }))
        .catch(err => sendJson(res, 500, { error: err instanceof Error ? err.message : "Delete failed" }));
      return;
    }

    if (urlPath === "/api/catalog/v1/refresh" && method === "POST") {
      if (!adminToken) {
        sendJson(res, 403, { error: "Catalog refresh disabled (PELORUS_ADMIN_TOKEN not configured)" });
        return;
      }
      if (!isAuthorizedAdmin(req, adminToken)) {
        sendJson(res, 401, { error: "Unauthorized" });
        return;
      }
      void store
        .refresh()
        .then(snap =>
          sendJson(res, 200, {
            ok: true,
            storage: snap.storage,
            totalSpots: snap.spots.length,
            totalRegions: snap.regions.length,
            sha256: snap.sha256,
          }),
        )
        .catch(err => sendJson(res, 500, { error: err instanceof Error ? err.message : "Refresh failed" }));
      return;
    }

    next();
  };
}
