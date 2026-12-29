/**
 * Authoritative Pelorus Marine Catalog Store.
 *
 * Supports two storage backends behind one clean interface:
 * - `mongodb`: Persists the shared, growing verified regional catalog (`spots`, `regions`,
 *   `starter_voyages`) in a dedicated `pelorus` MongoDB database on the cluster.
 *   Baseline spots/regions/voyages from Git are non-destructively seeded via `$setOnInsert`
 *   on startup so live MongoDB additions/edits survive pod restarts and redeployments.
 * - `memory`: Zero-dependency fallback used in local dev (`pnpm dev`) and unit tests.
 *
 * Design rule: Zero user accounts, zero PII, zero server-side user voyages.
 */

import { createHash } from "node:crypto";
import { MongoClient, type Collection, type Db, type Document } from "mongodb";
import {
  PANAMA_REGIONS,
  PANAMA_SPOTS,
  STARTER_VOYAGES,
  type LaunchSurface,
  type PanamaRegion,
  type PanamaSpot,
  type SpotCategory,
  type StarterVoyageTemplate,
  type TideWindow,
} from "../src/chart/panama.js";
import { resolveSpotProvenance } from "../src/chart/provenance.js";

export type CatalogStorageBackend = "mongodb" | "memory";

export interface CatalogBundlePayload {
  readonly schema: "pelorus-catalog/v1";
  readonly generatedAt: string;
  readonly storage: CatalogStorageBackend;
  readonly sha256: string;
  readonly counts: {
    readonly totalSpots: number;
    readonly launches: number;
    readonly anchorages: number;
    readonly marinas: number;
    readonly regions: number;
  };
  readonly regions: readonly PanamaRegion[];
  readonly spots: readonly PanamaSpot[];
  readonly starterVoyages: readonly StarterVoyageTemplate[];
}

export interface CatalogSnapshot {
  readonly storage: CatalogStorageBackend;
  readonly mongoConnected: boolean;
  readonly sha256: string;
  readonly updatedAt: string;
  readonly spots: readonly PanamaSpot[];
  readonly regions: readonly PanamaRegion[];
  readonly starterVoyages: readonly StarterVoyageTemplate[];
  readonly bundleJson: string;
  readonly geoJson: string;
}

export interface UpsertResult {
  readonly upserted: number;
  readonly modified: number;
  readonly totalSpots: number;
  readonly sha256: string;
}

export interface DeleteResult {
  readonly deleted: boolean;
  readonly totalSpots: number;
  readonly sha256: string;
}

export interface CatalogStore {
  readonly storage: CatalogStorageBackend;
  getSnapshot(): CatalogSnapshot;
  refresh(): Promise<CatalogSnapshot>;
  upsertSpots(spots: readonly PanamaSpot[]): Promise<UpsertResult>;
  deleteSpot(id: string): Promise<DeleteResult>;
  close(): Promise<void>;
}

const VALID_CATEGORIES = new Set<SpotCategory>(["launch", "anchorage", "marina"]);
const VALID_COASTS = new Set<PanamaSpot["coast"]>(["Pacific", "Caribbean", "Canal"]);
const VALID_LAUNCH_SURFACES = new Set<LaunchSurface>([
  "concrete-ramp",
  "marina-ramp",
  "river-ramp",
  "beach-launch",
]);
const VALID_TIDE_WINDOWS = new Set<TideWindow>(["all-tides", "mid-to-high", "high-only"]);

function stripMongoId<T>(doc: Document): T {
  const copy: Record<string, unknown> = { ...doc };
  delete copy._id;
  return copy as T;
}

function stableSortById<T extends { readonly id: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => a.id.localeCompare(b.id));
}

export function validateSpotInput(raw: unknown): PanamaSpot {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Spot must be a JSON object");
  }
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  const name = typeof obj.name === "string" ? obj.name.trim() : "";
  const region = typeof obj.region === "string" ? obj.region.trim() : "";
  const coast = obj.coast as PanamaSpot["coast"];
  const category = obj.category as SpotCategory;
  const lat = Number(obj.lat);
  const lon = Number(obj.lon);
  const depthHint = typeof obj.depthHint === "string" ? obj.depthHint.trim() : "";
  const notes = typeof obj.notes === "string" ? obj.notes.trim() : "";

  if (!id || id.length > 120 || !/^[a-z0-9][a-z0-9._:-]*$/i.test(id)) {
    throw new Error(`Invalid spot id: "${id}"`);
  }
  if (!name || name.length > 180) throw new Error(`Invalid spot name for "${id}"`);
  if (!region || region.length > 120) throw new Error(`Invalid spot region for "${id}"`);
  if (!VALID_COASTS.has(coast)) throw new Error(`Invalid coast "${String(coast)}" for "${id}"`);
  if (!VALID_CATEGORIES.has(category)) throw new Error(`Invalid category "${String(category)}" for "${id}"`);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) throw new Error(`Invalid lat for "${id}"`);
  if (!Number.isFinite(lon) || lon < -180 || lon > 180) throw new Error(`Invalid lon for "${id}"`);
  if (!notes || notes.length > 2000) throw new Error(`Invalid notes for "${id}"`);

  const optStr = (val: unknown, max = 300): string | undefined => {
    if (typeof val !== "string") return undefined;
    const trimmed = val.trim();
    return trimmed ? trimmed.slice(0, max) : undefined;
  };

  const launchSurface =
    typeof obj.launchSurface === "string" && VALID_LAUNCH_SURFACES.has(obj.launchSurface as LaunchSurface)
      ? (obj.launchSurface as LaunchSurface)
      : undefined;
  const tideWindow =
    typeof obj.tideWindow === "string" && VALID_TIDE_WINDOWS.has(obj.tideWindow as TideWindow)
      ? (obj.tideWindow as TideWindow)
      : undefined;

  const spot: PanamaSpot = {
    id,
    name,
    region,
    coast,
    category,
    lat: Number(lat.toFixed(6)),
    lon: Number(lon.toFixed(6)),
    depthHint: depthHint || "Verify visually",
    notes,
    ...(launchSurface ? { launchSurface } : {}),
    ...(tideWindow ? { tideWindow } : {}),
    ...(optStr(obj.vehicleNote, 200) ? { vehicleNote: optStr(obj.vehicleNote, 200) } : {}),
    ...(optStr(obj.holding, 120) ? { holding: optStr(obj.holding, 120) } : {}),
    ...(optStr(obj.protection, 160) ? { protection: optStr(obj.protection, 160) } : {}),
    ...(optStr(obj.osmRef, 120) ? { osmRef: optStr(obj.osmRef, 120) } : {}),
    ...(optStr(obj.officialUrl, 300) ? { officialUrl: optStr(obj.officialUrl, 300) } : {}),
    ...(obj.source === "curated" || obj.source === "osm" || obj.source === "user" || obj.source === "benthic"
      ? { source: obj.source }
      : { source: "curated" }),
  };
  return spot;
}

export function buildCatalogSnapshot(
  spotsInput: readonly PanamaSpot[],
  regionsInput: readonly PanamaRegion[],
  starterVoyagesInput: readonly StarterVoyageTemplate[],
  storage: CatalogStorageBackend,
  mongoConnected: boolean,
): CatalogSnapshot {
  const spots = spotsInput;
  const regions = regionsInput;
  const starterVoyages = starterVoyagesInput;

  const counts = {
    totalSpots: spots.length,
    launches: spots.filter(s => s.category === "launch").length,
    anchorages: spots.filter(s => s.category === "anchorage").length,
    marinas: spots.filter(s => s.category === "marina").length,
    regions: regions.length,
  };

  // Canonical content digest (independent of generatedAt timestamp so ETag stays stable)
  const canonicalForHash = JSON.stringify({
    regions: stableSortById(regions),
    spots: stableSortById(spots),
    starterVoyages: stableSortById(starterVoyages),
  });
  const sha256 = createHash("sha256").update(canonicalForHash).digest("hex");
  const updatedAt = new Date().toISOString();

  const bundle: CatalogBundlePayload = {
    schema: "pelorus-catalog/v1",
    generatedAt: updatedAt,
    storage,
    sha256,
    counts,
    regions,
    spots,
    starterVoyages,
  };

  const geo = {
    type: "FeatureCollection",
    name: "Pelorus Verified Regional Anchorages, Marinas & Boat Launches",
    storage,
    sha256,
    features: spots.map(s => {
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

  return {
    storage,
    mongoConnected,
    sha256,
    updatedAt,
    spots,
    regions,
    starterVoyages,
    bundleJson: JSON.stringify(bundle),
    geoJson: JSON.stringify(geo),
  };
}

export function createMemoryCatalogStore(): CatalogStore {
  const spotsMap = new Map<string, PanamaSpot>(PANAMA_SPOTS.map(s => [s.id, s]));
  const regions: readonly PanamaRegion[] = [...PANAMA_REGIONS];
  const starterVoyages: readonly StarterVoyageTemplate[] = [...STARTER_VOYAGES];
  let snapshot = buildCatalogSnapshot([...spotsMap.values()], regions, starterVoyages, "memory", false);

  const rebuild = () => {
    snapshot = buildCatalogSnapshot([...spotsMap.values()], regions, starterVoyages, "memory", false);
    return snapshot;
  };

  return {
    storage: "memory",
    getSnapshot: () => snapshot,
    async refresh() {
      return rebuild();
    },
    async upsertSpots(spots) {
      let upserted = 0;
      let modified = 0;
      for (const raw of spots) {
        const clean = validateSpotInput(raw);
        if (spotsMap.has(clean.id)) modified += 1;
        else upserted += 1;
        spotsMap.set(clean.id, clean);
      }
      const next = rebuild();
      return { upserted, modified, totalSpots: next.spots.length, sha256: next.sha256 };
    },
    async deleteSpot(id) {
      const deleted = spotsMap.delete(id);
      const next = rebuild();
      return { deleted, totalSpots: next.spots.length, sha256: next.sha256 };
    },
    async close() {
      // no-op for in-memory store
    },
  };
}

export interface MongoCatalogStoreOptions {
  readonly mongoUri: string;
  readonly dbName?: string;
  readonly refreshIntervalMs?: number;
}

export async function createMongoCatalogStore(options: MongoCatalogStoreOptions): Promise<CatalogStore> {
  const dbName = (options.dbName || "pelorus").trim();
  const refreshIntervalMs = options.refreshIntervalMs ?? 60_000;

  const client = new MongoClient(options.mongoUri, {
    appName: "pelorus-catalog",
    serverSelectionTimeoutMS: 8000,
    connectTimeoutMS: 8000,
    maxPoolSize: 10,
  });

  await client.connect();
  const db: Db = client.db(dbName);
  const spotsCol: Collection<Document> = db.collection("spots");
  const regionsCol: Collection<Document> = db.collection("regions");
  const voyagesCol: Collection<Document> = db.collection("starter_voyages");

  await Promise.all([
    spotsCol.createIndex({ id: 1 }, { unique: true }),
    spotsCol.createIndex({ region: 1, category: 1 }),
    regionsCol.createIndex({ id: 1 }, { unique: true }),
    voyagesCol.createIndex({ id: 1 }, { unique: true }),
  ]);

  // Non-destructive baseline seeding: inserts any Git catalog entries missing from MongoDB
  // while preserving any live edits or newly ingested spots already stored in MongoDB.
  const now = new Date().toISOString();
  if (PANAMA_SPOTS.length > 0) {
    await spotsCol.bulkWrite(
      PANAMA_SPOTS.map((spot, idx) => ({
        updateOne: {
          filter: { id: spot.id },
          update: {
            $setOnInsert: {
              ...spot,
              _seedOrder: idx,
              _seededAt: now,
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }

  if (PANAMA_REGIONS.length > 0) {
    await regionsCol.bulkWrite(
      PANAMA_REGIONS.map((region, idx) => ({
        updateOne: {
          filter: { id: region.id },
          update: {
            $setOnInsert: {
              ...region,
              _seedOrder: idx,
              _seededAt: now,
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }

  if (STARTER_VOYAGES.length > 0) {
    await voyagesCol.bulkWrite(
      STARTER_VOYAGES.map((voyage, idx) => ({
        updateOne: {
          filter: { id: voyage.id },
          update: {
            $setOnInsert: {
              ...voyage,
              _seedOrder: idx,
              _seededAt: now,
            },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }

  let mongoConnected = true;

  const stripInternalFields = <T>(doc: Document): T => {
    const cleaned = stripMongoId<Record<string, unknown>>(doc);
    delete cleaned._seedOrder;
    delete cleaned._seededAt;
    delete cleaned._updatedAt;
    return cleaned as T;
  };

  const loadSnapshotFromMongo = async (): Promise<CatalogSnapshot> => {
    const [spotDocs, regionDocs, voyageDocs] = await Promise.all([
      spotsCol.find({}).sort({ _seedOrder: 1, id: 1 }).toArray(),
      regionsCol.find({}).sort({ _seedOrder: 1, id: 1 }).toArray(),
      voyagesCol.find({}).sort({ _seedOrder: 1, id: 1 }).toArray(),
    ]);
    mongoConnected = true;
    const spots = spotDocs.map(d => stripInternalFields<PanamaSpot>(d));
    const regions = regionDocs.map(d => stripInternalFields<PanamaRegion>(d));
    const starterVoyages = voyageDocs.map(d => stripInternalFields<StarterVoyageTemplate>(d));
    return buildCatalogSnapshot(spots, regions, starterVoyages, "mongodb", true);
  };

  let snapshot = await loadSnapshotFromMongo();

  const timer =
    refreshIntervalMs > 0
      ? setInterval(() => {
          void loadSnapshotFromMongo()
            .then(next => {
              snapshot = next;
            })
            .catch(err => {
              mongoConnected = false;
              console.error("[pelorus] periodic MongoDB catalog refresh failed:", err instanceof Error ? err.message : err);
            });
        }, refreshIntervalMs)
      : null;
  timer?.unref();

  return {
    storage: "mongodb",
    getSnapshot: () => ({ ...snapshot, mongoConnected }),
    async refresh() {
      snapshot = await loadSnapshotFromMongo();
      return snapshot;
    },
    async upsertSpots(spots) {
      if (spots.length === 0) {
        return { upserted: 0, modified: 0, totalSpots: snapshot.spots.length, sha256: snapshot.sha256 };
      }
      const validated = spots.map(validateSpotInput);
      const ts = new Date().toISOString();
      const res = await spotsCol.bulkWrite(
        validated.map(spot => ({
          updateOne: {
            filter: { id: spot.id },
            update: {
              $set: {
                ...spot,
                _updatedAt: ts,
              },
              $setOnInsert: {
                _seedOrder: 100_000,
                _seededAt: ts,
              },
            },
            upsert: true,
          },
        })),
        { ordered: false },
      );
      snapshot = await loadSnapshotFromMongo();
      return {
        upserted: res.upsertedCount,
        modified: res.modifiedCount,
        totalSpots: snapshot.spots.length,
        sha256: snapshot.sha256,
      };
    },
    async deleteSpot(id) {
      const cleanId = id.trim();
      const res = await spotsCol.deleteOne({ id: cleanId });
      snapshot = await loadSnapshotFromMongo();
      return {
        deleted: res.deletedCount > 0,
        totalSpots: snapshot.spots.length,
        sha256: snapshot.sha256,
      };
    },
    async close() {
      if (timer) clearInterval(timer);
      await client.close();
    },
  };
}
