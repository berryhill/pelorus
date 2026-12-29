/**
 * Browser runtime mode detection & server catalog sync.
 *
 * - Hosted web (`hosted-web`): session-only browsing (`sessionStorage`), zero user accounts,
 *   loads the shared server catalog directly from `/api/catalog/v1/bundle.json`.
 * - Downloaded local (`local`): durable IndexedDB custody for personal voyages/spots/tiles,
 *   automatically syncs fresh verified spots/regions from the hosted Pelorus server when online
 *   and falls back seamlessly to cached/bundled data offline on the water.
 */

import { PANAMA_REGIONS, PANAMA_SPOTS, type PanamaRegion, type PanamaSpot } from "./chart/panama";

export type PelorusRuntimeMode = "hosted-web" | "local";

export interface PelorusRuntimeInfo {
  readonly mode: PelorusRuntimeMode;
  readonly storage?: "mongodb" | "memory";
  readonly sessionOnly: boolean;
  readonly accountsEnabled: false;
  readonly aiEnabled: boolean;
  readonly catalogEndpoint: string;
  readonly upstreamCatalogUrl: string;
  readonly repoUrl: string;
  readonly catalogSha256: string;
}

export interface SyncedCatalogState {
  readonly spots: readonly PanamaSpot[];
  readonly regions: readonly PanamaRegion[];
  readonly sha256: string;
  readonly syncedAt: string | null;
  readonly source: "bundled" | "cached" | "server";
}

export const DEFAULT_LOCAL_RUNTIME: PelorusRuntimeInfo = Object.freeze({
  mode: "local",
  sessionOnly: false,
  accountsEnabled: false,
  aiEnabled: true,
  catalogEndpoint: "/api/catalog/v1/bundle.json",
  upstreamCatalogUrl: "https://pelorus.172.233.132.209.sslip.io/api/catalog/v1/bundle.json",
  repoUrl: "https://github.com/berryhill/pelorus",
  catalogSha256: "bundled",
});

const DB_NAME = "pelorus-catalog-cache-v1";
const STORE_NAME = "catalog";
const RECORD_KEY = "bundle";
const CUSTOM_URL_KEY = "pelorus-upstream-catalog-url";

export function getConfiguredCatalogUrl(runtime: PelorusRuntimeInfo): string {
  if (runtime.mode === "hosted-web") return runtime.catalogEndpoint;
  try {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem(CUSTOM_URL_KEY) : null;
    if (saved && /^https?:\/\//i.test(saved.trim())) return saved.trim();
  } catch {
    // ignore
  }
  return runtime.upstreamCatalogUrl;
}

export function setConfiguredCatalogUrl(url: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    const clean = url.trim();
    if (!clean) localStorage.removeItem(CUSTOM_URL_KEY);
    else if (/^https?:\/\//i.test(clean)) localStorage.setItem(CUSTOM_URL_KEY, clean);
  } catch {
    // ignore
  }
}

export async function detectRuntimeInfo(): Promise<PelorusRuntimeInfo> {
  if (typeof fetch === "undefined") return DEFAULT_LOCAL_RUNTIME;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    const res = await fetch("/api/runtime", { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return DEFAULT_LOCAL_RUNTIME;
    const data = (await res.json()) as Partial<PelorusRuntimeInfo>;
    const mode: PelorusRuntimeMode = data.mode === "hosted-web" ? "hosted-web" : "local";
    return {
      mode,
      ...(data.storage === "mongodb" || data.storage === "memory" ? { storage: data.storage } : {}),
      sessionOnly: typeof data.sessionOnly === "boolean" ? data.sessionOnly : mode === "hosted-web",
      accountsEnabled: false,
      aiEnabled: typeof data.aiEnabled === "boolean" ? data.aiEnabled : mode === "local",
      catalogEndpoint: data.catalogEndpoint || DEFAULT_LOCAL_RUNTIME.catalogEndpoint,
      upstreamCatalogUrl: data.upstreamCatalogUrl || DEFAULT_LOCAL_RUNTIME.upstreamCatalogUrl,
      repoUrl: data.repoUrl || DEFAULT_LOCAL_RUNTIME.repoUrl,
      catalogSha256: data.catalogSha256 || "bundled",
    };
  } catch {
    return DEFAULT_LOCAL_RUNTIME;
  }
}

interface StoredCatalogRecord {
  readonly etag: string | null;
  readonly sha256: string;
  readonly syncedAt: string;
  readonly spots: readonly PanamaSpot[];
  readonly regions: readonly PanamaRegion[];
}

function openCatalogDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readStoredCatalog(): Promise<StoredCatalogRecord | null> {
  const db = await openCatalogDb();
  if (!db) return null;
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(RECORD_KEY);
      req.onsuccess = () => {
        const val = req.result as StoredCatalogRecord | undefined;
        if (val && Array.isArray(val.spots) && val.spots.length > 0) resolve(val);
        else resolve(null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeStoredCatalog(rec: StoredCatalogRecord): Promise<void> {
  const db = await openCatalogDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(rec, RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadInitialCatalog(sessionOnly: boolean): Promise<SyncedCatalogState> {
  if (!sessionOnly) {
    const cached = await readStoredCatalog();
    if (cached && cached.spots.length >= PANAMA_SPOTS.length) {
      return {
        spots: cached.spots,
        regions: cached.regions.length > 0 ? cached.regions : PANAMA_REGIONS,
        sha256: cached.sha256,
        syncedAt: cached.syncedAt,
        source: "cached",
      };
    }
  }
  return {
    spots: PANAMA_SPOTS,
    regions: PANAMA_REGIONS,
    sha256: "bundled",
    syncedAt: null,
    source: "bundled",
  };
}

/**
 * Pulls the latest versioned marine catalog bundle from the hosted Pelorus server.
 * Uses ETag conditional GET so unchanged catalogs return 304 instantly.
 */
export async function syncServerCatalog(
  url: string,
  persistOffline: boolean,
  signal?: AbortSignal,
): Promise<SyncedCatalogState> {
  const existing = persistOffline ? await readStoredCatalog() : null;
  const headers: Record<string, string> = {};
  if (existing?.etag) headers["If-None-Match"] = existing.etag;

  const res = await fetch(url, { headers, signal });
  if (res.status === 304 && existing) {
    return {
      spots: existing.spots,
      regions: existing.regions.length > 0 ? existing.regions : PANAMA_REGIONS,
      sha256: existing.sha256,
      syncedAt: new Date().toISOString(),
      source: "server",
    };
  }
  if (!res.ok) throw new Error(`Catalog sync HTTP ${res.status}`);

  const json = (await res.json()) as {
    schema?: string;
    sha256?: string;
    spots?: PanamaSpot[];
    regions?: PanamaRegion[];
  };
  if (json.schema !== "pelorus-catalog/v1" || !Array.isArray(json.spots) || json.spots.length === 0) {
    throw new Error("Invalid pelorus-catalog/v1 bundle payload");
  }

  const syncedAt = new Date().toISOString();
  const sha256 = typeof json.sha256 === "string" ? json.sha256 : "synced";
  const regions = Array.isArray(json.regions) && json.regions.length > 0 ? json.regions : PANAMA_REGIONS;

  if (persistOffline) {
    await writeStoredCatalog({
      etag: res.headers.get("etag"),
      sha256,
      syncedAt,
      spots: json.spots,
      regions,
    });
  }

  return {
    spots: json.spots,
    regions,
    sha256,
    syncedAt,
    source: "server",
  };
}
