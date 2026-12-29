import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { createCatalogMiddleware } from "../server/catalogApi";
import { createMemoryCatalogStore, validateSpotInput } from "../server/catalogStore";
import { SessionVoyageRepository } from "../src/storage/repository";

function invokeMiddleware(
  mw: ReturnType<typeof createCatalogMiddleware>,
  method: string,
  url: string,
  headers: Record<string, string> = {},
  bodyPayload?: unknown,
): Promise<{ status: number; headers: Record<string, string>; body: string; calledNext: boolean }> {
  return new Promise(resolve => {
    const outHeaders: Record<string, string> = {};
    let body = "";
    let status = 200;
    let calledNext = false;

    const emitter = new EventEmitter();
    const req = Object.assign(emitter, { method, url, headers }) as unknown as IncomingMessage;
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

    if (bodyPayload !== undefined) {
      queueMicrotask(() => {
        emitter.emit("data", Buffer.from(JSON.stringify(bodyPayload), "utf8"));
        emitter.emit("end");
      });
    }
  });
}

describe("Hosted web session mode & authoritative catalog API", () => {
  const mw = createCatalogMiddleware({ mode: "hosted-web", aiEnabled: false });

  it("exposes /healthz and /api/runtime announcing zero-account session-only hosted mode", async () => {
    const health = await invokeMiddleware(mw, "GET", "/healthz");
    expect(health.status).toBe(200);
    const hJson = JSON.parse(health.body) as { ok: boolean; mode: string; storage: string; spots: number };
    expect(hJson.ok).toBe(true);
    expect(hJson.mode).toBe("hosted-web");
    expect(hJson.storage).toBe("memory");
    expect(hJson.spots).toBeGreaterThanOrEqual(400);

    const rt = await invokeMiddleware(mw, "GET", "/api/runtime");
    expect(rt.status).toBe(200);
    const rJson = JSON.parse(rt.body) as {
      mode: string;
      storage: string;
      sessionOnly: boolean;
      accountsEnabled: boolean;
      aiEnabled: boolean;
    };
    expect(rJson.mode).toBe("hosted-web");
    expect(rJson.storage).toBe("memory");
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

  it("guards live catalog write endpoints with Bearer admin token and rotates ETag on upsert/delete", async () => {
    const store = createMemoryCatalogStore();
    const initialCount = store.getSnapshot().spots.length;
    const initialSha = store.getSnapshot().sha256;
    const adminMw = createCatalogMiddleware({
      mode: "hosted-web",
      aiEnabled: false,
      store,
      adminToken: "test-secret-token",
    });

    // Rejects missing/wrong token
    const unauth = await invokeMiddleware(adminMw, "POST", "/api/catalog/v1/spots", {}, { spots: [] });
    expect(unauth.status).toBe(401);

    // Accepts valid Bearer token and upserts a new spot
    const upsert = await invokeMiddleware(
      adminMw,
      "POST",
      "/api/catalog/v1/spots",
      { authorization: "Bearer test-secret-token" },
      {
        spots: [
          {
            id: "test-live-cay-anchorage",
            name: "Test Live Cay",
            region: "San Blas",
            coast: "Caribbean",
            category: "anchorage",
            lat: 9.555,
            lon: -78.888,
            depthHint: "4m sand",
            notes: "Verified via live test upsert",
          },
        ],
      },
    );
    expect(upsert.status).toBe(200);
    const uJson = JSON.parse(upsert.body) as { ok: boolean; upserted: number; totalSpots: number; sha256: string };
    expect(uJson.ok).toBe(true);
    expect(uJson.upserted).toBe(1);
    expect(uJson.totalSpots).toBe(initialCount + 1);
    expect(uJson.sha256).not.toBe(initialSha);

    // Delete restores original count & digest
    const del = await invokeMiddleware(adminMw, "DELETE", "/api/catalog/v1/spots/test-live-cay-anchorage", {
      authorization: "Bearer test-secret-token",
    });
    expect(del.status).toBe(200);
    const dJson = JSON.parse(del.body) as { ok: boolean; deleted: boolean; totalSpots: number };
    expect(dJson.deleted).toBe(true);
    expect(dJson.totalSpots).toBe(initialCount);

    expect(() => validateSpotInput({ id: "bad spot!", name: "X" })).toThrow();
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
