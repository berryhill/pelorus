import { describe, expect, it } from "vitest";
import { STARTER_VOYAGES } from "../src/chart/panama";
import { currentStateOf, verifyCustodyPacket } from "../src/chart/revisions";
import { readVoyageState, writeVoyageSource } from "../src/chart/source";
import { enumerateRouteCorridorTiles } from "../src/chart/tileCache";
import { MemoryVoyageRepository } from "../src/storage/repository";
import { VoyageApplication } from "../src/workspace";

describe("Piton-style VoyageApplication custody, CAS & offline corridor math", () => {
  it("seeds Panama starter voyages and round-trips canonical source", async () => {
    const app = await VoyageApplication.open(new MemoryVoyageRepository());
    const snap = app.getSnapshot();
    expect(snap.voyages).toHaveLength(STARTER_VOYAGES.length);
    const active = snap.voyages[0];
    const st = currentStateOf(active);
    const serialized = writeVoyageSource(st);
    expect(serialized.startsWith("// Pelorus browser-typescript/v1; units=nm; voyage source")).toBe(true);
    expect(readVoyageState(serialized)).toEqual(st);
  });

  it("enforces stale expectedRevisionId CAS, idempotency replay, and immutable undo/redo", async () => {
    const app = await VoyageApplication.open(new MemoryVoyageRepository());
    const active = app.getSnapshot().voyages[0];
    const initialRev = active.currentRevisionId;
    const baseState = currentStateOf(active);

    const nextState = {
      ...baseState,
      waypoints: [
        ...baseState.waypoints,
        { id: "wp-new", name: "Extra Reef Clear", lat: 7.52, lon: -79.98, kind: "pass" as const },
      ],
    };

    const commit1 = await app.commitProposal({
      voyageId: active.id,
      expectedRevisionId: initialRev,
      idempotencyKey: "cmd-1",
      units: "nm",
      summary: "Add waypoint",
      state: nextState,
    });
    expect(commit1.idempotentReplay).toBe(false);
    expect(commit1.voyage.revisions).toHaveLength(2);

    // Idempotent replay with same key returns same revision without duplicating
    const replay = await app.commitProposal({
      voyageId: active.id,
      expectedRevisionId: initialRev,
      idempotencyKey: "cmd-1",
      units: "nm",
      summary: "Add waypoint",
      state: nextState,
    });
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.revisionId).toBe(commit1.revisionId);

    // Different key with stale expectedRevisionId must be rejected
    await expect(
      app.commitProposal({
        voyageId: active.id,
        expectedRevisionId: initialRev,
        idempotencyKey: "cmd-stale",
        units: "nm",
        summary: "Stale edit",
        state: nextState,
      }),
    ).rejects.toThrow(/Stale revision base/);

    // Undo and Redo travel immutable revision lineage without losing history
    const undone = await app.undo(active.id);
    expect(undone?.currentRevisionId).toBe(initialRev);
    expect(currentStateOf(undone!).waypoints).toHaveLength(baseState.waypoints.length);

    const redone = await app.redo(active.id);
    expect(redone?.currentRevisionId).toBe(commit1.revisionId);
    expect(currentStateOf(redone!).waypoints).toHaveLength(baseState.waypoints.length + 1);
  });

  it("verifies portable SHA-256 custody packets and rejects tampering", async () => {
    const app = await VoyageApplication.open(new MemoryVoyageRepository());
    const active = app.getSnapshot().voyages[0];
    const packet = await app.exportCustody(active.id);
    expect(packet.schema).toBe("pelorus-custody/v1");
    expect(packet.safety.official_ecdis).toBe(false);

    const imported = await app.importCustody(packet);
    expect(imported.id).not.toBe(active.id);
    expect(app.getSnapshot().voyages).toHaveLength(STARTER_VOYAGES.length + 1);

    // Tampering with packet name must fail SHA-256 check
    const tampered = { ...packet, voyage: { ...packet.voyage, name: "Tampered" } };
    await expect(verifyCustodyPacket(tampered)).rejects.toThrow(/SHA-256 mismatch/);
  });

  it("enumerates deduplicated slippy tiles along a Panama route corridor", () => {
    const tiles = enumerateRouteCorridorTiles(STARTER_VOYAGES[0].state.waypoints, 8, 11, 2.5, 500);
    expect(tiles.length).toBeGreaterThan(8);
    expect(tiles.length).toBeLessThan(200);
    expect(tiles.every(t => t.z >= 8 && t.z <= 11)).toBe(true);
  });
});
