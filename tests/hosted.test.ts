import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { createCatalogMiddleware } from "../server/catalogApi";
import { SessionVoyageRepository } from "../src/storage/repository";

function invokeMiddleware(
  mw: ReturnType<typeof createCatalogMiddleware>,
  method: string,
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: Record<string, string>; body: string; calledNext: boolean }> {
  return new Promise(resolve => {
    const outHeaders: Record<string, string> = {};
    let body = "";
    let status = 200;
    let calledNext = false;

    const req = { method, url, headers } as unknown as IncomingMessage;
    const res = {
      set statusCode(code: number) {
        status = code;
      },
      get statusCode() {
        return status;
      },
      setHeader(k: string, v: string) {
        outHeaders[k.toLowerCase()] = String(v);
      },
      end(chunk?: string) {
        if (chunk) body += chunk;
        resolve({ status, headers: outHeaders, body, calledNext });
      },
    } as unknown as ServerResponse;

    mw(req, res, () => {
      calledNext = true;
      resolve({ status, headers: outHeaders, body, calledNext });
    });
  });
}

describe("Hosted web session mode & authoritative catalog API", () => {
  const mw = createCatalogMiddleware({ mode: "hosted-web", aiEnabled: false });

  it("exposes /healthz and /api/runtime announcing zero-account session-only hosted mode", async () => {
    const health = await invokeMiddleware(mw, "GET", "/healthz");
    expect(health.status).toBe(200);
    const hJson = JSON.parse(health.body) as { ok: boolean; mode: string; spots: number };
    expect(hJson.ok).toBe(true);
    expect(hJson.mode).toBe("hosted-web");
    expect(hJson.spots).toBeGreaterThanOrEqual(400);

    const rt = await invokeMiddleware(mw, "GET", "/api/runtime");
    expect(rt.status).toBe(200);
    const rJson = JSON.parse(rt.body) as {
      mode: string;
      sessionOnly: boolean;
      accountsEnabled: boolean;
      aiEnabled: boolean;
    };
    expect(rJson.mode).toBe("hosted-web");
    expect(rJson.sessionOnly).toBe(true);
    expect(rJson.accountsEnabled).toBe(false);
    expect(rJson.aiEnabled).toBe(false);
  });

  it("serves CORS-enabled /api/catalog/v1/bundle.json with ETag 304 support and GeoJSON feed", async () => {
    const res1 = await invokeMiddleware(mw, "GET", "/api/catalog/v1/bundle.json");
    expect(res1.status).toBe(200);
    expect(res1.headers["access-control-allow-origin"]).toBe("*");
    expect(res1.headers["etag"]).toBeTruthy();

    const bundle = JSON.parse(res1.body) as { schema: string; spots: unknown[]; counts: { totalSpots: number } };
    expect(bundle.schema).toBe("pelorus-catalog/v1");
    expect(bundle.spots.length).toBe(bundle.counts.totalSpots);
    expect(bundle.spots.length).toBeGreaterThanOrEqual(400);

    // Conditional ETag GET returns 304 Not Modified
    const res304 = await invokeMiddleware(mw, "GET", "/api/catalog/v1/bundle.json", {
      "if-none-match": res1.headers["etag"],
    });
    expect(res304.status).toBe(304);

    // GeoJSON feed
    const geo = await invokeMiddleware(mw, "GET", "/api/catalog/v1/spots.geojson");
    expect(geo.status).toBe(200);
    const geoJson = JSON.parse(geo.body) as { type: string; features: unknown[] };
    expect(geoJson.type).toBe("FeatureCollection");
    expect(geoJson.features.length).toBe(bundle.spots.length);
  });

  it("persists session-only voyages in SessionVoyageRepository with optimistic CAS checks", async () => {
    sessionStorage.clear();
    const repo = new SessionVoyageRepository();
    const initial = await repo.load();
    expect(initial.version).toBe(0);

    const saved = await repo.save(0, { activeVoyageId: "v1", voyages: [], receipts: {} });
    expect(saved.version).toBe(1);
    expect((await repo.load()).activeVoyageId).toBe("v1");

    await expect(repo.save(0, { activeVoyageId: "v2", voyages: [], receipts: {} })).rejects.toThrow(/CAS conflict/);
  });
});
