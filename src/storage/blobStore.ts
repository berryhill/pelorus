/**
 * Piton-inspired IndexedDB binary blob store for offline nautical chart tiles
 * (Satellite, Ocean Bathymetry, OpenSeaMap, OSM) and imported binary assets.
 * Keeps Voyage custody JSON tiny (< 5 KB per voyage) while persisting megabytes
 * of offline chart tiles locally. Transparently falls back to memory in tests.
 */

const DB_NAME = "pelorus-tile-blobs-v1";
const STORE_NAME = "tiles";

export interface TileBlobRecord {
  readonly key: string;
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly cachedAt: number;
}

export interface TileCacheStats {
  readonly count: number;
  readonly totalBytes: number;
}

const memoryStore = new Map<string, TileBlobRecord>();

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function putTileBlob(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const rec: TileBlobRecord = { key, bytes, contentType, cachedAt: Date.now() };
  memoryStore.set(key, rec);
  const db = await openDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(rec, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function getTileBlob(key: string): Promise<TileBlobRecord | null> {
  const mem = memoryStore.get(key);
  if (mem) return mem;
  const db = await openDb();
  if (!db) return null;
  const rec = await new Promise<TileBlobRecord | null>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        const val = req.result as TileBlobRecord | undefined;
        if (val && val.bytes) {
          const bytes = val.bytes instanceof Uint8Array ? val.bytes : new Uint8Array(val.bytes);
          resolve({ key, bytes, contentType: val.contentType || "image/png", cachedAt: val.cachedAt || 0 });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  if (rec) memoryStore.set(key, rec);
  return rec;
}

export async function getTileCacheStats(): Promise<TileCacheStats> {
  const db = await openDb();
  if (!db) {
    let totalBytes = 0;
    for (const rec of memoryStore.values()) totalBytes += rec.bytes.byteLength;
    return { count: memoryStore.size, totalBytes };
  }
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      let count = 0;
      let totalBytes = 0;
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const val = cursor.value as TileBlobRecord | undefined;
          count += 1;
          totalBytes += val?.bytes?.byteLength ?? 0;
          cursor.continue();
        } else {
          resolve({ count, totalBytes });
        }
      };
      cursorReq.onerror = () => resolve({ count: memoryStore.size, totalBytes: 0 });
    } catch {
      resolve({ count: memoryStore.size, totalBytes: 0 });
    }
  });
}

export async function clearTileCache(): Promise<void> {
  memoryStore.clear();
  const db = await openDb();
  if (!db) return;
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
