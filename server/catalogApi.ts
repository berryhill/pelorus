/**
 * Authoritative Pelorus Marine Catalog & Runtime API middleware.
 * Mounted in BOTH Vite dev (`mode: "local"`) and the k8s production server (`mode: "hosted-web"`).
 *
 * Design:
 * - Zero user accounts, zero PII, zero server-side user persistence.
 * - Serves the shared, growing verified regional dataset (`/api/catalog/v1/bundle.json` & `.geojson`)
 *   with ETag + CORS so downloaded local Pelorus instances automatically sync fresh ramps,
 *   marinas & anchorages from the hosted server while keeping personal routes/spots 100% local.
 */

import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PANAMA_REGIONS, PANAMA_SPOTS, STARTER_VOYAGES } from "../src/chart/panama.js";
import { resolveSpotProvenance } from "../src/chart/provenance.js";

export type PelorusRuntimeMode = "hosted-web" | "local";

export interface RuntimeInfoPayload {
  readonly mode: PelorusRuntimeMode;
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

export interface CatalogBundlePayload {
  readonly schema: "pelorus-catalog/v1";
  readonly generatedAt: string;
  readonly sha256: string;
  readonly counts: {
    readonly totalSpots: number;
    readonly launches: number;
    readonly anchorages: number;
    readonly marinas: number;
    readonly regions: number;
  };
  readonly regions: typeof PANAMA_REGIONS;
  readonly spots: typeof PANAMA_SPOTS;
  readonly starterVoyages: typeof STARTER_VOYAGES;
}

export interface CatalogMiddlewareOptions {
  readonly mode: PelorusRuntimeMode;
  readonly aiEnabled: boolean;
  readonly upstreamCatalogUrl?: string;
}

let cachedBundleJson: string | null = null;
let cachedBundleSha: string | null = null;
let cachedGeoJson: string | null = null;

function ensureCatalogCache(): { bundleJson: string; sha256: string; geoJson: string } {
  if (cachedBundleJson && cachedBundleSha && cachedGeoJson) {
    return { bundleJson: cachedBundleJson, sha256: cachedBundleSha, geoJson: cachedGeoJson };
  }

  const counts = {
    totalSpots: PANAMA_SPOTS.length,
    launches: PANAMA_SPOTS.filter(s => s.category === "launch").length,
    anchorages: PANAMA_SPOTS.filter(s => s.category === "anchorage").length,
    marinas: PANAMA_SPOTS.filter(s => s.category === "marina").length,
    regions: PANAMA_REGIONS.length,
  };

  const contentForHash = JSON.stringify({
    regions: PANAMA_REGIONS,
    spots: PANAMA_SPOTS,
    starterVoyages: STARTER_VOYAGES,
  });
  const sha256 = createHash("sha256").update(contentForHash).digest("hex");

  const bundle: CatalogBundlePayload = {
    schema: "pelorus-catalog/v1",
    generatedAt: new Date().toISOString(),
    sha256,
    counts,
    regions: PANAMA_REGIONS,
    spots: PANAMA_SPOTS,
    starterVoyages: STARTER_VOYAGES,
  };

  const geo = {
    type: "FeatureCollection",
    name: "Pelorus Verified Regional Anchorages, Marinas & Boat Launches",
    sha256,
    features: PANAMA_SPOTS.map(s => {
      const prov = resolveSpotProvenance(s);
      return {
        type: "Feature",
        id: s.id,
        properties: {
          name: s.name,
          region: s.region,
          coast: s.coast,
          category: s.category,
          trustLevel: prov.level,
          trustTier: prov.tierCode,
          trustLabel: prov.shortLabel,
          trustSummary: prov.summary,
          sources: prov.sources,
          verifyLinks: prov.verifyLinks,
          depthHint: s.depthHint,
          launchSurface: s.launchSurface ?? null,
          tideWindow: s.tideWindow ?? null,
          vehicleNote: s.vehicleNote ?? null,
          holding: s.holding ?? null,
          protection: s.protection ?? null,
          notes: s.notes,
        },
        geometry: {
          type: "Point",
          coordinates: [s.lon, s.lat],
        },
      };
    }),
  };

  cachedBundleJson = JSON.stringify(bundle);
  cachedBundleSha = sha256;
  cachedGeoJson = JSON.stringify(geo);
  return { bundleJson: cachedBundleJson, sha256: cachedBundleSha, geoJson: cachedGeoJson };
}

export function getCatalogSummary() {
  const { sha256 } = ensureCatalogCache();
  return {
    sha256,
    spotCount: PANAMA_SPOTS.length,
    regionCount: PANAMA_REGIONS.length,
  };
}

export function createCatalogMiddleware(options: CatalogMiddlewareOptions) {
  const defaultUpstream = (
    options.upstreamCatalogUrl ??
    process.env.PELORUS_UPSTREAM_CATALOG_URL ??
    "https://pelorus.172.233.132.209.sslip.io/api/catalog/v1/bundle.json"
  ).trim();

  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const urlPath = (req.url ?? "").split("?")[0];
    const method = req.method ?? "GET";

    if (urlPath === "/healthz" && (method === "GET" || method === "HEAD")) {
      const { sha256 } = ensureCatalogCache();
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      if (method === "HEAD") {
        res.end();
        return;
      }
      res.end(
        JSON.stringify({
          ok: true,
          service: "pelorus",
          mode: options.mode,
          spots: PANAMA_SPOTS.length,
          regions: PANAMA_REGIONS.length,
          catalogSha256: sha256.slice(0, 16),
        }),
      );
      return;
    }

    if (urlPath === "/api/runtime" && method === "GET") {
      const { sha256 } = ensureCatalogCache();
      const payload: RuntimeInfoPayload = {
        mode: options.mode,
        sessionOnly: options.mode === "hosted-web",
        accountsEnabled: false,
        aiEnabled: options.aiEnabled,
        catalogEndpoint: "/api/catalog/v1/bundle.json",
        upstreamCatalogUrl: defaultUpstream,
        repoUrl: "https://github.com/berryhill/pelorus",
        spotCount: PANAMA_SPOTS.length,
        regionCount: PANAMA_REGIONS.length,
        catalogSha256: sha256,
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
      const { bundleJson, sha256 } = ensureCatalogCache();
      const etag = `"${sha256.slice(0, 24)}"`;
      res.setHeader("ETag", etag);
      res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (req.headers["if-none-match"] === etag) {
        res.statusCode = 304;
        res.end();
        return;
      }
      res.statusCode = 200;
      res.end(method === "HEAD" ? undefined : bundleJson);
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
      const { geoJson, sha256 } = ensureCatalogCache();
      res.setHeader("ETag", `"geo-${sha256.slice(0, 24)}"`);
      res.setHeader("Cache-Control", "public, max-age=300");
      res.setHeader("Content-Type", "application/geo+json; charset=utf-8");
      res.statusCode = 200;
      res.end(method === "HEAD" ? undefined : geoJson);
      return;
    }

    next();
  };
}
