/**
 * Browser-local durable IndexedDB store for user-saved custom anchorages,
 * boat launches/ramps, and imported GPX/KML cruiser waypoint packs.
 * Transparently falls back to memory in headless/jsdom tests.
 */

import type { PanamaSpot } from "../chart/panama";

const DB_NAME = "pelorus-custom-spots-v1";
const STORE_NAME = "spots";
const RECORD_KEY = "user-spots";

let memorySpots: PanamaSpot[] = [];

function openSpotsDb(): Promise<IDBDatabase | null> {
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

export async function loadCustomSpots(): Promise<readonly PanamaSpot[]> {
  const db = await openSpotsDb();
  if (!db) return structuredClone(memorySpots);
  return new Promise(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(RECORD_KEY);
      req.onsuccess = () => {
        const val = req.result;
        if (Array.isArray(val)) {
          memorySpots = val as PanamaSpot[];
          resolve(structuredClone(memorySpots));
        } else {
          resolve([]);
        }
      };
      req.onerror = () => resolve(structuredClone(memorySpots));
    } catch {
      resolve(structuredClone(memorySpots));
    }
  });
}

export async function saveCustomSpots(spots: readonly PanamaSpot[]): Promise<readonly PanamaSpot[]> {
  const clean: PanamaSpot[] = spots.map(s => ({ ...s, source: "user" }));
  memorySpots = structuredClone(clean);
  const db = await openSpotsDb();
  if (!db) return structuredClone(memorySpots);
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(clean, RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  return structuredClone(memorySpots);
}
