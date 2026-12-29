/**
 * Browser-local durable VoyageWorkspace repository with optimistic CAS versioning,
 * modeled after Piton's `src/storage/repository.ts`.
 * Persists voyage documents & receipts in IndexedDB; provides MemoryVoyageRepository for tests.
 */

import type { VoyageDocument } from "../chart/revisions";

export interface WorkspaceReceipt {
  readonly idempotencyKey: string;
  readonly voyageId: string;
  readonly revisionId: string;
}

export interface VoyageWorkspaceSnapshot {
  readonly version: number;
  readonly activeVoyageId: string | null;
  readonly voyages: readonly VoyageDocument[];
  readonly receipts: Readonly<Record<string, WorkspaceReceipt>>;
}

export const EMPTY_WORKSPACE_SNAPSHOT: VoyageWorkspaceSnapshot = Object.freeze({
  version: 0,
  activeVoyageId: null,
  voyages: [],
  receipts: {},
});

export interface VoyageRepository {
  load(): Promise<VoyageWorkspaceSnapshot>;
  save(expectedVersion: number, next: Omit<VoyageWorkspaceSnapshot, "version">): Promise<VoyageWorkspaceSnapshot>;
}

const DB_NAME = "pelorus-workspace-v1";
const STORE_NAME = "state";
const RECORD_KEY = "workspace";

function openWorkspaceDb(): Promise<IDBDatabase | null> {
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

export class MemoryVoyageRepository implements VoyageRepository {
  private snapshot: VoyageWorkspaceSnapshot;

  constructor(initial: VoyageWorkspaceSnapshot = EMPTY_WORKSPACE_SNAPSHOT) {
    this.snapshot = structuredClone(initial);
  }

  async load(): Promise<VoyageWorkspaceSnapshot> {
    return structuredClone(this.snapshot);
  }

  async save(
    expectedVersion: number,
    next: Omit<VoyageWorkspaceSnapshot, "version">,
  ): Promise<VoyageWorkspaceSnapshot> {
    if (this.snapshot.version !== expectedVersion) {
      throw new Error(`CAS conflict: expected workspace version ${expectedVersion}, found ${this.snapshot.version}`);
    }
    this.snapshot = structuredClone({ ...next, version: expectedVersion + 1 });
    return structuredClone(this.snapshot);
  }
}

export class IndexedDbVoyageRepository implements VoyageRepository {
  private readonly fallback = new MemoryVoyageRepository();

  async load(): Promise<VoyageWorkspaceSnapshot> {
    const db = await openWorkspaceDb();
    if (!db) return this.fallback.load();

    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).get(RECORD_KEY);
        req.onsuccess = () => {
          const val = req.result as VoyageWorkspaceSnapshot | undefined;
          if (val && typeof val.version === "number" && Array.isArray(val.voyages)) {
            resolve(structuredClone(val));
          } else {
            resolve(structuredClone(EMPTY_WORKSPACE_SNAPSHOT));
          }
        };
        req.onerror = () => reject(req.error ?? new Error("Failed reading workspace from IndexedDB"));
      } catch (err) {
        reject(err);
      }
    });
  }

  async save(
    expectedVersion: number,
    next: Omit<VoyageWorkspaceSnapshot, "version">,
  ): Promise<VoyageWorkspaceSnapshot> {
    const db = await openWorkspaceDb();
    if (!db) return this.fallback.save(expectedVersion, next);

    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const getReq = store.get(RECORD_KEY);
        let saved: VoyageWorkspaceSnapshot | null = null;
        getReq.onsuccess = () => {
          const current = (getReq.result as VoyageWorkspaceSnapshot | undefined) ?? EMPTY_WORKSPACE_SNAPSHOT;
          if (current.version !== expectedVersion) {
            tx.abort();
            reject(new Error(`CAS conflict: expected workspace version ${expectedVersion}, found ${current.version}`));
            return;
          }
          saved = structuredClone({ ...next, version: expectedVersion + 1 });
          store.put(saved, RECORD_KEY);
        };
        getReq.onerror = () => reject(getReq.error ?? new Error("Failed checking workspace version"));
        tx.oncomplete = () => {
          if (saved) resolve(structuredClone(saved));
        };
        tx.onerror = () => reject(tx.error ?? new Error("Failed committing workspace transaction"));
      } catch (err) {
        reject(err);
      }
    });
  }
}

/**
 * Ephemeral browser-session repository (`sessionStorage`) for hosted web browsing.
 * Keeps web usage completely account-free with zero server-side user data and clean tab isolation.
 */
export class SessionVoyageRepository implements VoyageRepository {
  private readonly key = "pelorus-session-workspace-v1";
  private readonly fallback = new MemoryVoyageRepository();

  async load(): Promise<VoyageWorkspaceSnapshot> {
    if (typeof sessionStorage === "undefined") return this.fallback.load();
    try {
      const raw = sessionStorage.getItem(this.key);
      if (!raw) return structuredClone(EMPTY_WORKSPACE_SNAPSHOT);
      const parsed = JSON.parse(raw) as VoyageWorkspaceSnapshot;
      if (parsed && typeof parsed.version === "number" && Array.isArray(parsed.voyages)) {
        return structuredClone(parsed);
      }
      return structuredClone(EMPTY_WORKSPACE_SNAPSHOT);
    } catch {
      return structuredClone(EMPTY_WORKSPACE_SNAPSHOT);
    }
  }

  async save(
    expectedVersion: number,
    next: Omit<VoyageWorkspaceSnapshot, "version">,
  ): Promise<VoyageWorkspaceSnapshot> {
    if (typeof sessionStorage === "undefined") return this.fallback.save(expectedVersion, next);
    const current = await this.load();
    if (current.version !== expectedVersion) {
      throw new Error(`CAS conflict: expected workspace version ${expectedVersion}, found ${current.version}`);
    }
    const saved: VoyageWorkspaceSnapshot = structuredClone({ ...next, version: expectedVersion + 1 });
    sessionStorage.setItem(this.key, JSON.stringify(saved));
    return structuredClone(saved);
  }
}

export async function openVoyageRepository(options?: { sessionOnly?: boolean }): Promise<VoyageRepository> {
  if (options?.sessionOnly) {
    return new SessionVoyageRepository();
  }
  if (typeof indexedDB !== "undefined") {
    return new IndexedDbVoyageRepository();
  }
  return new MemoryVoyageRepository();
}
