/**
 * Spot legitimacy tiers, grounded source provenance, external marine verification links,
 * and browser-local mariner field-verification / flagging resolution.
 *
 * Advisory planning only — trust levels communicate evidence strength, never official ECDIS authority.
 */

import type { PanamaSpot } from "./panama";
import { SPOT_PROVENANCE_DATA, type OsmMatchKind } from "./spotProvenanceData";

export type SpotTrustLevel = "field" | "verified" | "satellite" | "candidate" | "flagged";

export type SpotSourceKind = "official" | "osm" | "satellite" | "benthic" | "field" | "import";

export interface SpotSourceRef {
  readonly kind: SpotSourceKind;
  readonly label: string;
  readonly url?: string;
  readonly detail?: string;
}

export interface SpotVerificationLink {
  readonly id: "noforeignland" | "google-maps" | "openseamap" | "osm" | "windy";
  readonly label: string;
  readonly url: string;
  readonly title: string;
}

export interface SpotFieldReview {
  readonly spotId: string;
  readonly status: "verified" | "flagged";
  readonly note?: string;
  readonly updatedAt: string; // ISO date string
}

export interface ResolvedSpotProvenance {
  readonly level: SpotTrustLevel;
  readonly tierCode: "★" | "L1" | "L2" | "L3" | "⚠";
  readonly shortLabel: string;
  readonly summary: string;
  readonly verifiedDate?: string;
  readonly sources: readonly SpotSourceRef[];
  readonly verifyLinks: readonly SpotVerificationLink[];
  readonly fieldReview?: SpotFieldReview;
}

const FACILITY_OSM_KINDS = new Set<OsmMatchKind>([
  "marina",
  "slipway",
  "pier",
  "anchorage",
  "mooring",
  "harbour",
]);

function osmKindLabel(kind: OsmMatchKind | undefined): string {
  switch (kind) {
    case "marina":
      return "OSM Marina";
    case "slipway":
      return "OSM Slipway";
    case "pier":
      return "OSM Pier";
    case "anchorage":
      return "OSM Anchorage";
    case "mooring":
      return "OSM Mooring";
    case "harbour":
      return "OSM Harbour";
    case "bay":
      return "OSM Bay";
    default:
      return "OpenStreetMap";
  }
}

function parseLiveOsmRef(spot: PanamaSpot): string | undefined {
  if (spot.osmRef && /^(node|way|relation)\/\d+$/.test(spot.osmRef)) {
    return spot.osmRef;
  }
  const match = spot.id.match(/^osm-(node|way|relation)-(\d+)$/);
  return match ? `${match[1]}/${match[2]}` : undefined;
}

function sanitizeHttpUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^https?:\/\/\S+$/i.test(trimmed)) return trimmed;
  return undefined;
}

/**
 * Generates always-live coordinate verification deep-links for any spot:
 *  - NoForeignland: community cruiser anchorage reviews, holding & dinghy notes
 *  - Google Maps: road access, trailer ramp photos, satellite & local reviews
 *  - OpenSeaMap: charted seamarks, buoys, lights & harbor approaches
 *  - Windy: local wind, swell & wave cross-check
 *  - OpenStreetMap (when no direct OSM object link is already in `sources`)
 */
export function buildSpotVerificationLinks(
  lat: number,
  lon: number,
  hasDirectOsmSource = false,
): readonly SpotVerificationLink[] {
  const latStr = lat.toFixed(5);
  const lonStr = lon.toFixed(5);
  const links: SpotVerificationLink[] = [
    {
      id: "noforeignland",
      label: "NoForeignland",
      url: `https://www.noforeignland.com/map?lat=${latStr}&lng=${lonStr}&zoom=14`,
      title: "Check cruiser anchorage reviews, holding reports & dinghy landings on NoForeignland",
    },
    {
      id: "google-maps",
      label: "Google Maps",
      url: `https://www.google.com/maps/search/?api=1&query=${latStr},${lonStr}`,
      title: "Inspect road access, boat ramp photos, parking & reviews on Google Maps",
    },
    {
      id: "openseamap",
      label: "OpenSeaMap",
      url: `https://map.openseamap.org/?zoom=15&lat=${latStr}&lon=${lonStr}`,
      title: "Inspect buoys, lights & charted seamarks on OpenSeaMap",
    },
    {
      id: "windy",
      label: "Windy",
      url: `https://www.windy.com/${latStr}/${lonStr}?waves,${latStr},${lonStr},11`,
      title: "Cross-check live wind, swell & waves on Windy",
    },
  ];
  if (!hasDirectOsmSource) {
    links.push({
      id: "osm",
      label: "OSM",
      url: `https://www.openstreetmap.org/#map=16/${latStr}/${lonStr}`,
      title: "Inspect exact OpenStreetMap shoreline & tags",
    });
  }
  return links;
}

/**
 * Resolves a spot's honest legitimacy tier, direct provenance links, and external verification links.
 */
export function resolveSpotProvenance(
  spot: PanamaSpot,
  fieldReview?: SpotFieldReview,
): ResolvedSpotProvenance {
  const curated = SPOT_PROVENANCE_DATA[spot.id];
  const liveOsmRef = parseLiveOsmRef(spot);
  const osmRef = curated?.osmRef ?? liveOsmRef;
  const officialUrl = sanitizeHttpUrl(curated?.officialUrl ?? spot.officialUrl);
  const officialLabel = curated?.officialLabel ?? "Official Site";

  const sources: SpotSourceRef[] = [];

  if (officialUrl) {
    sources.push({
      kind: "official",
      label: officialLabel,
      url: officialUrl,
      detail: "Verified official facility link",
    });
  }

  if (osmRef) {
    const label = curated?.osmKind
      ? `${osmKindLabel(curated.osmKind)}${curated.osmName ? ` · ${curated.osmName}` : ""}`
      : `OSM ${osmRef}`;
    sources.push({
      kind: "osm",
      label,
      url: `https://www.openstreetmap.org/${osmRef}`,
      detail: curated?.osmKind ? `Exact OpenStreetMap ${curated.osmKind} (${osmRef})` : `Live OpenStreetMap ${osmRef}`,
    });
  }

  if (spot.source === "benthic") {
    sources.push({
      kind: "benthic",
      label: "Allen Coral Atlas 5m",
      url: `https://allencoralatlas.org/atlas/#13.00/${spot.lat.toFixed(4)}/${spot.lon.toFixed(4)}`,
      detail: "Automated 5m benthic/geomorphic sheltered lagoon sand-pocket scan",
    });
  } else if (!spot.source || spot.source === "curated") {
    sources.push({
      kind: "satellite",
      label: "Esri Satellite z15–16",
      detail: "Visually verified on Esri World Imagery contact sheets (2026)",
    });
  } else if (spot.source === "user") {
    const isImportedOrAi =
      spot.region === "Imported GPX" ||
      spot.notes.startsWith("Imported from ") ||
      spot.notes.includes("Suggested by Pelorus AI");
    sources.push({
      kind: isImportedOrAi ? "import" : "field",
      label: isImportedOrAi ? "Imported / AI Spot" : "Mariner Pinned",
      detail: isImportedOrAi
        ? "External GPX/KML import or AI proposal — verify visually before routing"
        : "Saved locally by mariner in Pelorus",
    });
  }

  if (fieldReview) {
    const dateShort = fieldReview.updatedAt.slice(0, 10);
    sources.unshift({
      kind: "field",
      label:
        fieldReview.status === "verified"
          ? `Field-Verified (${dateShort})`
          : `Flagged (${dateShort})`,
      detail: fieldReview.note || (fieldReview.status === "verified" ? "Confirmed in field" : "Issue flagged by mariner"),
    });
  }

  // Determine honest legitimacy tier
  let level: SpotTrustLevel;
  let tierCode: ResolvedSpotProvenance["tierCode"];
  let shortLabel: string;
  let summary: string;
  let verifiedDate: string | undefined;

  const hasCuratedFacilityProof = Boolean(
    officialUrl || (curated?.osmKind && FACILITY_OSM_KINDS.has(curated.osmKind)),
  );

  if (fieldReview?.status === "flagged") {
    level = "flagged";
    tierCode = "⚠";
    shortLabel = "Flagged";
    summary = fieldReview.note
      ? `Flagged by you: ${fieldReview.note}`
      : "Flagged by you — verify conditions locally before approaching.";
    verifiedDate = fieldReview.updatedAt.slice(0, 10);
  } else if (fieldReview?.status === "verified") {
    level = "field";
    tierCode = "★";
    shortLabel = "Field-Verified";
    summary = fieldReview.note
      ? `Field-verified by you: ${fieldReview.note}`
      : "Personally verified by you on the water.";
    verifiedDate = fieldReview.updatedAt.slice(0, 10);
  } else if (spot.source === "osm" || spot.source === "benthic") {
    level = "candidate";
    tierCode = "L3";
    shortLabel = spot.source === "benthic" ? "L3 · Sand Scan" : "L3 · Live OSM";
    summary =
      spot.source === "benthic"
        ? "Auto-detected 5m Allen Coral Atlas sheltered sand pocket — unverified lead; inspect reef passes on satellite."
        : "Auto-discovered from live OpenStreetMap Overpass scan — unvetted lead; verify visually before routing.";
  } else if (spot.source === "user") {
    const isImportedOrAi =
      spot.region === "Imported GPX" ||
      spot.notes.startsWith("Imported from ") ||
      spot.notes.includes("Suggested by Pelorus AI");
    if (isImportedOrAi) {
      level = "candidate";
      tierCode = "L3";
      shortLabel = "L3 · Imported";
      summary = "Imported waypoint or AI suggestion — inspect on satellite & verify locally.";
    } else {
      level = "field";
      tierCode = "★";
      shortLabel = "My Spot";
      summary = "Pinned directly by you in Pelorus.";
    }
  } else if (hasCuratedFacilityProof) {
    level = "verified";
    tierCode = "L1";
    shortLabel = "L1 · Verified";
    const proofBits: string[] = [];
    if (officialUrl) proofBits.push("official marina site");
    if (curated?.osmKind) proofBits.push(`OSM ${curated.osmKind}`);
    proofBits.push("Esri satellite z15/z16");
    summary = `Multi-source confirmed (${proofBits.join(" + ")}). Verify local tides & approach visually.`;
    verifiedDate = "2026-12";
  } else {
    level = "satellite";
    tierCode = "L2";
    shortLabel = "L2 · Sat-Checked";
    summary = curated?.osmKind === "bay"
      ? `Pin visually checked on Esri World Imagery + matched to OSM bay (${curated.osmName ?? curated.osmRef}). Verify depths & passes visually.`
      : "Pin visually checked on Esri World Imagery z15/z16 for water/bay placement. Verify local depth, holding & passes visually.";
    verifiedDate = "2026-12";
  }

  return {
    level,
    tierCode,
    shortLabel,
    summary,
    verifiedDate,
    sources,
    verifyLinks: buildSpotVerificationLinks(spot.lat, spot.lon, Boolean(osmRef)),
    ...(fieldReview ? { fieldReview } : {}),
  };
}

export const TRUST_LEVEL_META: Readonly<
  Record<SpotTrustLevel, { readonly label: string; readonly short: string; readonly description: string }>
> = Object.freeze({
  field: {
    label: "★ Field",
    short: "★",
    description: "Personally field-verified or custom pinned by you",
  },
  verified: {
    label: "L1 Verified",
    short: "L1",
    description: "Multi-source: exact OSM facility / official website + Esri satellite check",
  },
  satellite: {
    label: "L2 Sat",
    short: "L2",
    description: "Curated bay/launch visually checked on Esri World Imagery z15/z16",
  },
  candidate: {
    label: "L3 Scan",
    short: "L3",
    description: "Auto-detected OSM / Coral Atlas sand pocket or imported lead — verify visually",
  },
  flagged: {
    label: "⚠ Flagged",
    short: "⚠",
    description: "Flagged by you with a caution or issue note",
  },
});
