/**
 * Immutable content-addressed VoyageRevision lineage (`rev-<sha256>`),
 * mirroring Piton's `DesignRevision` / `TerrainRevision` custody architecture.
 */

import { canonicalJson, PELORUS_SAFETY_TRUTH, sha256Hex, type PelorusSafetyTruth } from "../domain";
import { readVoyageState, validateVoyageStateSpec, writeVoyageSource, type VoyageStateSpec } from "./source";

export interface VoyageRevision {
  readonly revisionId: string;
  readonly parentRevisionId: string | null;
  readonly createdAt: string;
  readonly summary: string;
  readonly source: string;
  readonly sourceSha256: string;
  readonly safety: PelorusSafetyTruth;
}

export interface VoyageDocument {
  readonly id: string;
  readonly kind: "voyage";
  readonly name: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly currentRevisionId: string;
  readonly revisions: readonly VoyageRevision[];
}

export interface VoyageProposal {
  readonly voyageId: string;
  readonly expectedRevisionId: string | null;
  readonly idempotencyKey: string;
  readonly units: "nm";
  readonly summary: string;
  readonly state: VoyageStateSpec;
}

export interface PortableVoyageCustodyPacket {
  readonly schema: "pelorus-custody/v1";
  readonly exportedAt: string;
  readonly safety: PelorusSafetyTruth;
  readonly voyage: VoyageDocument;
  readonly sha256: string;
}

export function parseVoyageProposal(input: unknown): VoyageProposal {
  if (!input || typeof input !== "object") {
    throw new Error("Proposal must be an object");
  }
  const p = input as Partial<VoyageProposal>;
  if (typeof p.voyageId !== "string" || !p.voyageId.trim()) {
    throw new Error("Invalid proposal voyageId");
  }
  if (p.expectedRevisionId !== null && (typeof p.expectedRevisionId !== "string" || !p.expectedRevisionId.trim())) {
    throw new Error("Invalid proposal expectedRevisionId");
  }
  if (typeof p.idempotencyKey !== "string" || !p.idempotencyKey.trim()) {
    throw new Error("Invalid proposal idempotencyKey");
  }
  if (p.units !== "nm") {
    throw new Error("Invalid proposal units: expected 'nm'");
  }
  const state = validateVoyageStateSpec(p.state);
  const summary = typeof p.summary === "string" && p.summary.trim()
    ? p.summary.trim().slice(0, 120)
    : "Update voyage";
  return {
    voyageId: p.voyageId.trim(),
    expectedRevisionId: p.expectedRevisionId ?? null,
    idempotencyKey: p.idempotencyKey.trim(),
    units: "nm",
    summary,
    state,
  };
}

export async function makeVoyageRevision(params: {
  parentRevisionId: string | null;
  state: VoyageStateSpec;
  summary: string;
  createdAt?: string;
}): Promise<VoyageRevision> {
  const source = writeVoyageSource(params.state);
  const sourceSha256 = await sha256Hex(source);
  const createdAt = params.createdAt ?? new Date().toISOString();
  const revDigest = await sha256Hex(
    canonicalJson({
      parentRevisionId: params.parentRevisionId,
      sourceSha256,
      summary: params.summary,
    }),
  );
  return {
    revisionId: `rev-${revDigest.slice(0, 16)}`,
    parentRevisionId: params.parentRevisionId,
    createdAt,
    summary: params.summary.trim().slice(0, 120) || "Voyage revision",
    source,
    sourceSha256,
    safety: PELORUS_SAFETY_TRUTH,
  };
}

export function currentRevisionOf(voyage: VoyageDocument): VoyageRevision {
  const found = voyage.revisions.find(r => r.revisionId === voyage.currentRevisionId);
  if (!found) {
    throw new Error(`Voyage ${voyage.id} missing current revision ${voyage.currentRevisionId}`);
  }
  return found;
}

export function currentStateOf(voyage: VoyageDocument): VoyageStateSpec {
  return readVoyageState(currentRevisionOf(voyage).source);
}

export async function buildCustodyPacket(voyage: VoyageDocument): Promise<PortableVoyageCustodyPacket> {
  const exportedAt = new Date().toISOString();
  const payload = {
    schema: "pelorus-custody/v1" as const,
    exportedAt,
    safety: PELORUS_SAFETY_TRUTH,
    voyage,
  };
  const sha256 = await sha256Hex(canonicalJson(payload));
  return { ...payload, sha256 };
}

export async function verifyCustodyPacket(input: unknown): Promise<PortableVoyageCustodyPacket> {
  if (!input || typeof input !== "object") throw new Error("Custody packet must be a JSON object");
  const packet = input as Partial<PortableVoyageCustodyPacket>;
  if (packet.schema !== "pelorus-custody/v1") {
    throw new Error(`Unsupported custody schema: ${String(packet.schema)}`);
  }
  if (!packet.voyage || !Array.isArray(packet.voyage.revisions) || packet.voyage.revisions.length === 0) {
    throw new Error("Custody packet contains no voyage revisions");
  }
  // Verify every revision's source parses cleanly and matches its sourceSha256
  for (const rev of packet.voyage.revisions) {
    readVoyageState(rev.source);
    const actualHash = await sha256Hex(rev.source);
    if (actualHash !== rev.sourceSha256) {
      throw new Error(`Revision ${rev.revisionId} failed SHA-256 integrity check`);
    }
  }
  const expectedPacketHash = await sha256Hex(
    canonicalJson({
      schema: packet.schema,
      exportedAt: packet.exportedAt,
      safety: packet.safety,
      voyage: packet.voyage,
    }),
  );
  if (packet.sha256 !== expectedPacketHash) {
    throw new Error("Custody packet envelope SHA-256 mismatch");
  }
  return packet as PortableVoyageCustodyPacket;
}
