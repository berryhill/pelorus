/**
 * Browser-local store for:
 *  1) User-saved custom anchorages, boat launches/ramps & imported GPX/KML packs
 *  2) Mariner field-verification & caution flags on any spot (built-in or custom)
 * - Local mode: durable IndexedDB persistence (survives browser restarts & offline passages)
 * - Hosted web mode (`sessionOnly: true`): ephemeral `sessionStorage` (zero server user data)
 * Transparently falls back to memory in headless/jsdom tests.
 */

import type { PanamaSpot } from "../chart/panama";
import type { SpotFieldReview } from "../chart/provenance";

const DB_NAME = "pelorus-custom-spots-v1";
const STORE_NAME = "spots";
const REVIEWS_STORE_NAME = "reviews";
const RECORD_KEY = "user-spots";
const REVIEWS_KEY = "spot-reviews";
const SESSION_KEY = "pelorus-session-custom-spots-v1";
const SESSION_REVIEWS_KEY = "pelorus-session-spot-reviews-v1";

let memorySpots: PanamaSpot[] = [];
let memoryReviews: Record<string, SpotFieldReview> = {};

function openSpotsDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
        if (!db.objectStoreNames.contains(REVIEWS_STORE_NAME)) {
          db.createObjectStore(REVIEWS_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function loadCustomSpots(sessionOnly = false): Promise<readonly PanamaSpot[]> {
  if (sessionOnly) {
    if (typeof sessionStorage === "undefined") return structuredClone(memorySpots);
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? (parsed as PanamaSpot[]) : [];
    } catch {
      return [];
    }
  }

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

export async function saveCustomSpots(spots: readonly PanamaSpot[], sessionOnly = false): Promise<readonly PanamaSpot[]> {
  const clean: PanamaSpot[] = spots.map(s => ({ ...s, source: "user" }));
  memorySpots = structuredClone(clean);

  if (sessionOnly) {
    if (typeof sessionStorage !== "undefined") {
      try {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(clean));
      } catch {
        // ignore quota issues
      }
    }
    return structuredClone(clean);
  }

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

export async function loadSpotReviews(sessionOnly = false): Promise<Readonly<Record<string, SpotFieldReview>>> {
  if (sessionOnly) {
    if (typeof sessionStorage === "undefined") return structuredClone(memoryReviews);
    try {
      const raw = sessionStorage.getItem(SESSION_REVIEWS_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : {};
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, SpotFieldReview>)
        : {};
    } catch {
      return {};
    }
  }

  const db = await openSpotsDb();
  if (!db) return structuredClone(memoryReviews);
  return new Promise(resolve => {
    try {
      if (!db.objectStoreNames.contains(REVIEWS_STORE_NAME)) {
        resolve(structuredClone(memoryReviews));
        return;
      }
      const tx = db.transaction(REVIEWS_STORE_NAME, "readonly");
      const req = tx.objectStore(REVIEWS_STORE_NAME).get(REVIEWS_KEY);
      req.onsuccess = () => {
        const val = req.result;
        if (val && typeof val === "object" && !Array.isArray(val)) {
          memoryReviews = val as Record<string, SpotFieldReview>;
          resolve(structuredClone(memoryReviews));
        } else {
          resolve({});
        }
      };
      req.onerror = () => resolve(structuredClone(memoryReviews));
    } catch {
      resolve(structuredClone(memoryReviews));
    }
  });
}

async function persistReviews(
  next: Record<string, SpotFieldReview>,
  sessionOnly = false,
): Promise<Readonly<Record<string, SpotFieldReview>>> {
  memoryReviews = structuredClone(next);
  if (sessionOnly) {
    if (typeof sessionStorage !== "undefined") {
      try {
        sessionStorage.setItem(SESSION_REVIEWS_KEY, JSON.stringify(next));
      } catch {
        // ignore quota issues
      }
    }
    return structuredClone(next);
  }

  const db = await openSpotsDb();
  if (!db || !db.objectStoreNames.contains(REVIEWS_STORE_NAME)) {
    return structuredClone(memoryReviews);
  }
  await new Promise<void>(resolve => {
    try {
      const tx = db.transaction(REVIEWS_STORE_NAME, "readwrite");
      tx.objectStore(REVIEWS_STORE_NAME).put(next, REVIEWS_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
  return structuredClone(memoryReviews);
}

export async function saveSpotReview(
  current: Readonly<Record<string, SpotFieldReview>>,
  review: SpotFieldReview,
  sessionOnly = false,
): Promise<Readonly<Record<string, SpotFieldReview>>> {
  const next: Record<string, SpotFieldReview> = {
    ...current,
    [review.spotId]: {
      spotId: review.spotId,
      status: review.status,
      ...(review.note?.trim() ? { note: review.note.trim().slice(0, 220) } : {}),
      updatedAt: review.updatedAt,
    },
  };
  return persistReviews(next, sessionOnly);
}

export async function clearSpotReview(
  current: Readonly<Record<string, SpotFieldReview>>,
  spotId: string,
  sessionOnly = false,
): Promise<Readonly<Record<string, SpotFieldReview>>> {
  const next: Record<string, SpotFieldReview> = { ...current };
  delete next[spotId];
  return persistReviews(next, sessionOnly);
}
