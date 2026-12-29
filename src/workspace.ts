/**
 * Single browser-local command & custody authority (`VoyageApplication`),
 * directly modeled after Piton's `WorkspaceApplication` + `window.pitonBridge`.
 * Both the GUI and `window.pelorusBridge` commit through this exact boundary.
 */

import { STARTER_VOYAGES } from "./chart/panama";
import {
  buildCustodyPacket,
  currentRevisionOf,
  currentStateOf,
  makeVoyageRevision,
  parseVoyageProposal,
  verifyCustodyPacket,
  type PortableVoyageCustodyPacket,
  type VoyageDocument,
  type VoyageProposal,
} from "./chart/revisions";
import { EMPTY_VOYAGE_SPEC, type VoyageStateSpec } from "./chart/source";
import { computeRouteSummary, makeId, PELORUS_SAFETY_TRUTH } from "./domain";
import type { VoyageRepository, VoyageWorkspaceSnapshot } from "./storage/repository";

type Listener = (snapshot: VoyageWorkspaceSnapshot) => void;

export class VoyageApplication {
  private readonly repo: VoyageRepository;
  private snapshot: VoyageWorkspaceSnapshot;
  private readonly listeners = new Set<Listener>();
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(repo: VoyageRepository, initial: VoyageWorkspaceSnapshot) {
    this.repo = repo;
    this.snapshot = initial;
  }

  static async open(repo: VoyageRepository): Promise<VoyageApplication> {
    const loaded = await repo.load();
    const app = new VoyageApplication(repo, loaded);
    // First-run bootstrap: seed the 3 verified Panama starter voyages so the chart is immediately useful
    if (loaded.voyages.length === 0) {
      await app.seedStarterVoyages();
    }
    return app;
  }

  getSnapshot(): VoyageWorkspaceSnapshot {
    return this.snapshot;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit() {
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async commitState(next: Omit<VoyageWorkspaceSnapshot, "version">): Promise<VoyageWorkspaceSnapshot> {
    const saved = await this.repo.save(this.snapshot.version, next);
    this.snapshot = saved;
    this.emit();
    return saved;
  }

  private async seedStarterVoyages(): Promise<void> {
    await this.enqueue(async () => {
      if (this.snapshot.voyages.length > 0) return;
      const now = new Date().toISOString();
      const voyages: VoyageDocument[] = [];
      for (const tpl of STARTER_VOYAGES) {
        const rev = await makeVoyageRevision({
          parentRevisionId: null,
          state: tpl.state,
          summary: `Starter voyage: ${tpl.name}`,
          createdAt: now,
        });
        voyages.push({
          id: tpl.id,
          kind: "voyage",
          name: tpl.name,
          createdAt: now,
          updatedAt: now,
          currentRevisionId: rev.revisionId,
          revisions: [rev],
        });
      }
      await this.commitState({
        activeVoyageId: voyages[0]?.id ?? null,
        voyages,
        receipts: this.snapshot.receipts,
      });
    });
  }

  async selectVoyage(voyageId: string): Promise<VoyageWorkspaceSnapshot> {
    return this.enqueue(async () => {
      if (!this.snapshot.voyages.some(v => v.id === voyageId)) {
        throw new Error(`Unknown voyage: ${voyageId}`);
      }
      if (this.snapshot.activeVoyageId === voyageId) return this.snapshot;
      return this.commitState({
        activeVoyageId: voyageId,
        voyages: this.snapshot.voyages,
        receipts: this.snapshot.receipts,
      });
    });
  }

  async createVoyage(name: string, initialState: VoyageStateSpec = EMPTY_VOYAGE_SPEC, summary = "Create voyage"): Promise<VoyageDocument> {
    return this.enqueue(async () => {
      const cleanName = name.trim().slice(0, 80) || "Untitled Panama Voyage";
      const now = new Date().toISOString();
      const rev = await makeVoyageRevision({
        parentRevisionId: null,
        state: initialState,
        summary,
        createdAt: now,
      });
      const doc: VoyageDocument = {
        id: makeId("voyage"),
        kind: "voyage",
        name: cleanName,
        createdAt: now,
        updatedAt: now,
        currentRevisionId: rev.revisionId,
        revisions: [rev],
      };
      await this.commitState({
        activeVoyageId: doc.id,
        voyages: [doc, ...this.snapshot.voyages],
        receipts: this.snapshot.receipts,
      });
      return doc;
    });
  }

  async renameVoyage(voyageId: string, nextName: string): Promise<VoyageDocument> {
    return this.enqueue(async () => {
      const clean = nextName.trim().slice(0, 80);
      if (!clean) throw new Error("Voyage name cannot be empty");
      const now = new Date().toISOString();
      let updated: VoyageDocument | null = null;
      const voyages = this.snapshot.voyages.map(v => {
        if (v.id !== voyageId) return v;
        updated = { ...v, name: clean, updatedAt: now };
        return updated;
      });
      if (!updated) throw new Error(`Unknown voyage: ${voyageId}`);
      await this.commitState({
        activeVoyageId: this.snapshot.activeVoyageId,
        voyages,
        receipts: this.snapshot.receipts,
      });
      return updated;
    });
  }

  async duplicateVoyage(voyageId: string): Promise<VoyageDocument> {
    const found = this.snapshot.voyages.find(v => v.id === voyageId);
    if (!found) throw new Error(`Unknown voyage: ${voyageId}`);
    return this.createVoyage(`${found.name} (Copy)`, currentStateOf(found), `Duplicated from ${found.name}`);
  }

  async deleteVoyage(voyageId: string): Promise<VoyageWorkspaceSnapshot> {
    return this.enqueue(async () => {
      const remaining = this.snapshot.voyages.filter(v => v.id !== voyageId);
      const nextActive =
        this.snapshot.activeVoyageId === voyageId
          ? (remaining[0]?.id ?? null)
          : this.snapshot.activeVoyageId;
      return this.commitState({
        activeVoyageId: nextActive,
        voyages: remaining,
        receipts: this.snapshot.receipts,
      });
    });
  }

  /**
   * Core Piton-style immutable commit boundary:
   * validates proposal envelope, checks expectedRevisionId CAS, enforces idempotencyKey,
   * appends content-addressed child VoyageRevision without mutating history.
   */
  async commitProposal(rawProposal: unknown): Promise<{ voyage: VoyageDocument; revisionId: string; idempotentReplay: boolean }> {
    const proposal: VoyageProposal = parseVoyageProposal(rawProposal);
    return this.enqueue(async () => {
      const existingReceipt = this.snapshot.receipts[proposal.idempotencyKey];
      if (existingReceipt) {
        const replayDoc = this.snapshot.voyages.find(v => v.id === existingReceipt.voyageId);
        if (replayDoc) {
          return { voyage: replayDoc, revisionId: existingReceipt.revisionId, idempotentReplay: true };
        }
      }

      const target = this.snapshot.voyages.find(v => v.id === proposal.voyageId);
      if (!target) throw new Error(`Unknown voyage: ${proposal.voyageId}`);

      if (proposal.expectedRevisionId !== target.currentRevisionId) {
        throw new Error(
          `Stale revision base for ${proposal.voyageId}: expected ${proposal.expectedRevisionId}, current is ${target.currentRevisionId}`,
        );
      }

      const rev = await makeVoyageRevision({
        parentRevisionId: target.currentRevisionId,
        state: proposal.state,
        summary: proposal.summary,
      });

      // Keep linear history from current pointer if user undid and branched, preserving prior revisions as immutable custody
      const alreadyExists = target.revisions.some(r => r.revisionId === rev.revisionId);
      const revisions = alreadyExists ? target.revisions : [...target.revisions, rev];
      const updated: VoyageDocument = {
        ...target,
        updatedAt: rev.createdAt,
        currentRevisionId: rev.revisionId,
        revisions,
      };

      const voyages = this.snapshot.voyages.map(v => (v.id === target.id ? updated : v));
      const receipts = {
        ...this.snapshot.receipts,
        [proposal.idempotencyKey]: {
          idempotencyKey: proposal.idempotencyKey,
          voyageId: updated.id,
          revisionId: rev.revisionId,
        },
      };

      await this.commitState({
        activeVoyageId: this.snapshot.activeVoyageId,
        voyages,
        receipts,
      });

      return { voyage: updated, revisionId: rev.revisionId, idempotentReplay: false };
    });
  }

  /**
   * Moves currentRevisionId pointer to any immutable revision in the voyage's lineage (instant Undo / Redo / History travel).
   */
  async checkoutRevision(voyageId: string, revisionId: string): Promise<VoyageDocument> {
    return this.enqueue(async () => {
      let updated: VoyageDocument | null = null;
      const now = new Date().toISOString();
      const voyages = this.snapshot.voyages.map(v => {
        if (v.id !== voyageId) return v;
        if (!v.revisions.some(r => r.revisionId === revisionId)) {
          throw new Error(`Revision ${revisionId} not found in voyage ${voyageId}`);
        }
        updated = { ...v, currentRevisionId: revisionId, updatedAt: now };
        return updated;
      });
      if (!updated) throw new Error(`Unknown voyage: ${voyageId}`);
      await this.commitState({
        activeVoyageId: this.snapshot.activeVoyageId,
        voyages,
        receipts: this.snapshot.receipts,
      });
      return updated;
    });
  }

  async undo(voyageId: string): Promise<VoyageDocument | null> {
    const target = this.snapshot.voyages.find(v => v.id === voyageId);
    if (!target) return null;
    const current = currentRevisionOf(target);
    if (!current.parentRevisionId) return null;
    return this.checkoutRevision(voyageId, current.parentRevisionId);
  }

  async redo(voyageId: string): Promise<VoyageDocument | null> {
    const target = this.snapshot.voyages.find(v => v.id === voyageId);
    if (!target) return null;
    const children = target.revisions.filter(r => r.parentRevisionId === target.currentRevisionId);
    if (children.length === 0) return null;
    return this.checkoutRevision(voyageId, children[children.length - 1].revisionId);
  }

  async exportCustody(voyageId: string): Promise<PortableVoyageCustodyPacket> {
    const target = this.snapshot.voyages.find(v => v.id === voyageId);
    if (!target) throw new Error(`Unknown voyage: ${voyageId}`);
    return buildCustodyPacket(target);
  }

  async importCustody(rawPacket: unknown): Promise<VoyageDocument> {
    const verified = await verifyCustodyPacket(rawPacket);
    return this.enqueue(async () => {
      const now = new Date().toISOString();
      const imported: VoyageDocument = {
        ...verified.voyage,
        id: makeId("voyage"), // Never overwrite an existing voyage ID on import (Piton custody invariant)
        updatedAt: now,
      };
      await this.commitState({
        activeVoyageId: imported.id,
        voyages: [imported, ...this.snapshot.voyages],
        receipts: this.snapshot.receipts,
      });
      return imported;
    });
  }

  /**
   * Bounded browser bridge facade (`window.pelorusBridge`) modeled after `window.pitonBridge`
   * so external scripts or AI agents can inspect/propose voyages through the exact same authority.
   */
  createBridgeFacade() {
    return {
      protocol: "pelorus-browser-bridge/v1" as const,
      safety: PELORUS_SAFETY_TRUTH,
      inspect: () => {
        const snap = this.getSnapshot();
        const active = snap.voyages.find(v => v.id === snap.activeVoyageId) ?? null;
        const state = active ? currentStateOf(active) : null;
        const summary = state
          ? computeRouteSummary(state.waypoints, state.vessel.cruiseKnots, state.vessel.fuelLph)
          : null;
        return {
          version: snap.version,
          voyageCount: snap.voyages.length,
          voyages: snap.voyages.map(v => ({
            id: v.id,
            name: v.name,
            currentRevisionId: v.currentRevisionId,
            revisionCount: v.revisions.length,
          })),
          activeVoyage: active
            ? {
                id: active.id,
                name: active.name,
                currentRevisionId: active.currentRevisionId,
                state,
                summary,
              }
            : null,
        };
      },
      createVoyage: (name: string, state?: VoyageStateSpec) => this.createVoyage(name, state),
      commitProposal: (proposal: unknown) => this.commitProposal(proposal),
      undo: (voyageId: string) => this.undo(voyageId),
      redo: (voyageId: string) => this.redo(voyageId),
      exportCustody: (voyageId: string) => this.exportCustody(voyageId),
    };
  }
}
