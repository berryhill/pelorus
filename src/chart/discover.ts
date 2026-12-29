/**
 * Live 100% free marine anchorage & boat-launch scanner combining:
 *  1) OpenStreetMap / OpenSeaMap Overpass API (ramps, slipways, anchorages, moorings, marinas, piers)
 *  2) Allen Coral Atlas 5m WFS (sheltered reef-lagoon sand pockets for coral archipelagos like San Blas & Bocas)
 */

import { haversineDistanceNm } from "../domain";
import { inferRegionalCoast, type LaunchSurface, type PanamaSpot, type SpotCategory } from "./panama";
import type { GeoBounds } from "./weather";

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

const ACA_WFS_ENDPOINT = "https://allencoralatlas.org/geoserver/ows";

export interface OverpassElement {
  readonly type: "node" | "way" | "relation";
  readonly id: number;
  readonly lat?: number;
  readonly lon?: number;
  readonly center?: { readonly lat: number; readonly lon: number };
  readonly tags?: Record<string, string>;
}

export interface CoralAtlasFeature {
  readonly id?: string;
  readonly properties?: {
    readonly class_name?: string;
    readonly area_sqkm?: number;
  };
  readonly geometry?: {
    readonly type?: string;
    readonly coordinates?: unknown;
  };
}

function classifyOsmElement(tags: Record<string, string>): {
  category: SpotCategory;
  defaultLabel: string;
  launchSurface?: LaunchSurface;
  depthHint: string;
  notes: string;
} | null {
  const seamark = (tags["seamark:type"] ?? "").toLowerCase();
  const leisure = (tags.leisure ?? "").toLowerCase();
  const amenity = (tags.amenity ?? "").toLowerCase();
  const manMade = (tags.man_made ?? "").toLowerCase();
  const mooring = (tags.mooring ?? "").toLowerCase();

  if (leisure === "slipway" || amenity === "boat_ramp") {
    const surfaceTag = (tags.surface ?? "").toLowerCase();
    const launchSurface: LaunchSurface =
      surfaceTag.includes("sand") || surfaceTag.includes("gravel") || surfaceTag.includes("dirt")
        ? "beach-launch"
        : "concrete-ramp";
    const extras = [
      tags.surface ? `surface: ${tags.surface}` : "",
      tags.access ? `access: ${tags.access}` : "",
      tags.fee ? `fee: ${tags.fee}` : "",
      tags.description ?? tags.note ?? "",
    ].filter(Boolean);
    return {
      category: "launch",
      defaultLabel: "OSM Boat Ramp / Slipway",
      launchSurface,
      depthHint: "Verify ramp depth & tide visually",
      notes: extras.join(" · ") || "Mapped OpenStreetMap boat launch / slipway.",
    };
  }

  if (
    seamark === "anchorage" ||
    seamark === "anchorage_area" ||
    seamark === "anchor_berth" ||
    seamark === "mooring" ||
    amenity === "anchorage" ||
    (mooring !== "" && mooring !== "no" && mooring !== "private")
  ) {
    const cat = tags["seamark:anchorage:category"] ?? tags["seamark:mooring:category"] ?? "";
    const seabed = tags["seamark:seabed_surface:nature"] ?? "";
    const extras = [
      cat ? `category: ${cat}` : "",
      seabed ? `bottom: ${seabed}` : "",
      mooring && mooring !== "yes" ? `mooring: ${mooring}` : "",
      tags["seamark:information"] ?? tags.description ?? tags.note ?? "",
    ].filter(Boolean);
    return {
      category: "anchorage",
      defaultLabel: seamark === "mooring" || mooring ? "OSM Mooring / Anchorage" : "OpenSeaMap Anchorage",
      depthHint: seabed ? `${seabed} (verify depth)` : "Verify depth & reef clearance",
      notes: extras.join(" · ") || "Mapped OpenSeaMap / OSM anchorage or mooring.",
    };
  }

  if (leisure === "marina" || seamark === "harbour" || seamark === "small_craft_facility") {
    const harbourCat = (tags["seamark:harbour:category"] ?? "").toLowerCase();
    if (harbourCat === "anchorage") {
      return {
        category: "anchorage",
        defaultLabel: "OpenSeaMap Harbor Anchorage",
        depthHint: "Verify approach depth visually",
        notes: tags.description ?? tags.note ?? "OpenSeaMap harbor anchorage.",
      };
    }
    const extras = [
      tags["seamark:harbour:category"] ?? "",
      tags.website ?? "",
      tags.description ?? tags.note ?? "",
    ].filter(Boolean);
    return {
      category: "marina",
      defaultLabel: seamark === "harbour" ? "OpenSeaMap Harbor" : "OSM Marina",
      depthHint: "Check harbor approach depth",
      notes: extras.join(" · ") || "Mapped OpenStreetMap / OpenSeaMap marina or harbor.",
    };
  }

  if (manMade === "pier" && (tags.name || tags["seamark:name"])) {
    return {
      category: "launch",
      defaultLabel: "Mapped Pier / Landing",
      launchSurface: "concrete-ramp",
      depthHint: "Check pier draft & tide",
      notes: tags.description ?? tags.note ?? "Mapped coastal pier / boat landing (OpenStreetMap).",
    };
  }

  return null;
}

function inferPanamaRegionLabel(lat: number, lon: number, fallback: string): string {
  if (lat >= 9.08 && lat <= 9.48 && lon >= -82.5 && lon <= -81.85) return "Bocas del Toro";
  if (lat >= 8.66 && lat <= 9.66 && lon >= -79.08 && lon <= -77.39) return "San Blas";
  if (lat >= 9.5 && lat <= 9.68 && lon >= -79.72 && lon <= -79.4) return "Portobelo";
  if (lat >= 8.15 && lat <= 8.75 && lon >= -79.2 && lon <= -78.75) return "Las Perlas";
  if (lat >= 12.2 && lat <= 13.6 && lon >= -82.0 && lon <= -81.0) return "CO San Andrés & Providencia";
  if (lon < -82.55) {
    if (inferRegionalCoast(lat, lon) === "Caribbean") return "CR Caribbean";
    if (lat >= 9.85 && lon <= -84.8) return "CR Guanacaste";
    if (lat >= 9.25) return "CR Central & Nicoya";
    return "CR Osa & Golfo Dulce";
  }
  if (lon > -77.4 && lat >= 7.8 && lat <= 8.75 && lon <= -76.5) return "CO Capurganá & Urabá";
  if (lon > -76.5 && lon <= -74.7 && lat >= 9.0 && lat <= 11.2) return "CO Cartagena & Rosario";
  if (lon > -74.7 && lat >= 10.8 && lat <= 12.7) return "CO Santa Marta & Tayrona";
  if (lat < 7.3 && lon >= -79.2 && lon <= -76.8) return "CO Pacific (Chocó)";
  return fallback;
}

export function parseOverpassSpots(
  elements: readonly OverpassElement[],
  existingSpots: readonly PanamaSpot[] = [],
): readonly PanamaSpot[] {
  const results: PanamaSpot[] = [];

  for (const el of elements) {
    const lat = typeof el.lat === "number" ? el.lat : el.center?.lat;
    const lon = typeof el.lon === "number" ? el.lon : el.center?.lon;
    if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) {
      continue;
    }
    const tags = el.tags ?? {};
    const classified = classifyOsmElement(tags);
    if (!classified) continue;

    // Deduplicate against curated/user spots & earlier discovered elements within ~0.07 NM (~130m)
    const tooClose = [...existingSpots, ...results].some(
      s => s.category === classified.category && haversineDistanceNm({ lat, lon }, s) < 0.07,
    );
    if (tooClose) continue;

    const rawName = tags.name || tags["seamark:name"] || tags.alt_name || classified.defaultLabel;
    const rawWeb = tags.website || tags["contact:website"] || "";
    const officialUrl = /^https?:\/\/\S+$/i.test(rawWeb.trim()) ? rawWeb.trim() : undefined;
    results.push({
      id: `osm-${el.type}-${el.id}`,
      name: rawName.trim().slice(0, 80),
      region: inferPanamaRegionLabel(lat, lon, "OSM Live"),
      coast: inferRegionalCoast(lat, lon),
      category: classified.category,
      source: "osm",
      lat: Number(lat.toFixed(6)),
      lon: Number(lon.toFixed(6)),
      depthHint: classified.depthHint,
      notes: classified.notes,
      osmRef: `${el.type}/${el.id}`,
      ...(officialUrl ? { officialUrl } : {}),
      ...(classified.launchSurface ? { launchSurface: classified.launchSurface } : {}),
    });
  }

  return results;
}

function polygonRingCentroid(geometry: CoralAtlasFeature["geometry"]): { lat: number; lon: number } | null {
  if (!geometry?.coordinates || !Array.isArray(geometry.coordinates)) return null;
  let ring: unknown[] | null = null;
  if (geometry.type === "Polygon") {
    ring = Array.isArray(geometry.coordinates[0]) ? (geometry.coordinates[0] as unknown[]) : null;
  } else if (geometry.type === "MultiPolygon") {
    const firstPoly = geometry.coordinates[0];
    ring = Array.isArray(firstPoly) && Array.isArray(firstPoly[0]) ? (firstPoly[0] as unknown[]) : null;
  }
  if (!ring || ring.length === 0) return null;

  let sumLat = 0;
  let sumLon = 0;
  let count = 0;
  for (const pt of ring) {
    if (Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
      sumLon += Number(pt[0]);
      sumLat += Number(pt[1]);
      count += 1;
    }
  }
  if (count === 0) return null;
  return { lat: sumLat / count, lon: sumLon / count };
}

const SHELTERED_GEOMORPHIC_CLASSES = new Set([
  "Deep Lagoon",
  "Shallow Lagoon",
  "Sheltered Reef Slope",
  "Back Reef Slope",
]);

/**
 * Extracts sheltered sand-pocket anchorage candidates from Allen Coral Atlas WFS
 * geomorphic (`Deep Lagoon`, `Shallow Lagoon`, `Sheltered Reef Slope`, `Back Reef Slope`)
 * and benthic (`Sand`) features, deduplicating against already-mapped anchorages.
 */
export function parseCoralAtlasSandPockets(
  geomorphicFeatures: readonly CoralAtlasFeature[],
  benthicFeatures: readonly CoralAtlasFeature[] = [],
  existingSpots: readonly PanamaSpot[] = [],
): readonly PanamaSpot[] {
  const sandCentroids: Array<{ lat: number; lon: number; areaSqKm: number }> = [];
  for (const f of benthicFeatures) {
    if (f.properties?.class_name !== "Sand") continue;
    const areaSqKm = Number(f.properties?.area_sqkm ?? 0);
    if (!Number.isFinite(areaSqKm) || areaSqKm < 0.005) continue;
    const c = polygonRingCentroid(f.geometry);
    if (c) sandCentroids.push({ ...c, areaSqKm });
  }

  // Sort sheltered lagoon polygons largest-first so primary anchorage basins win deduping
  const candidates = geomorphicFeatures
    .filter(f => {
      const cls = f.properties?.class_name ?? "";
      const area = Number(f.properties?.area_sqkm ?? 0);
      return SHELTERED_GEOMORPHIC_CLASSES.has(cls) && Number.isFinite(area) && area >= 0.015;
    })
    .sort((a, b) => Number(b.properties?.area_sqkm ?? 0) - Number(a.properties?.area_sqkm ?? 0));

  const results: PanamaSpot[] = [];

  for (let i = 0; i < candidates.length; i++) {
    const f = candidates[i];
    const cls = f.properties?.class_name ?? "Sheltered Lagoon";
    const areaSqKm = Number(f.properties?.area_sqkm ?? 0);
    const center = polygonRingCentroid(f.geometry);
    if (!center) continue;

    // Prefer snapping onto a nearby mapped Sand patch inside this lagoon if available
    const nearbySand = sandCentroids
      .filter(s => haversineDistanceNm(center, s) <= 0.22)
      .sort((a, b) => b.areaSqKm - a.areaSqKm)[0];
    const target = nearbySand ?? center;

    // Deduplicate against curated/user/OSM spots and earlier sand pockets within 0.22 NM (~400m)
    const tooClose = [...existingSpots, ...results].some(
      s => s.category === "anchorage" && haversineDistanceNm(target, s) < 0.22,
    );
    if (tooClose) continue;

    const areaHa = Math.max(1, Math.round(areaSqKm * 100));
    const sandLabel = nearbySand ? "Sand" : "Lagoon sand/patch";
    results.push({
      id: `aca-${f.id ? String(f.id).replace(/[^a-zA-Z0-9_-]/g, "") : `pocket-${i}`}`,
      name: `${cls} Pocket (${areaHa} ha)`,
      region: inferPanamaRegionLabel(target.lat, target.lon, "Coral Atlas"),
      coast: inferRegionalCoast(target.lat, target.lon),
      category: "anchorage",
      source: "benthic",
      lat: Number(target.lat.toFixed(6)),
      lon: Number(target.lon.toFixed(6)),
      depthHint: cls === "Deep Lagoon" ? "5–14m lagoon (verify depth)" : "2–7m shallow lagoon (verify draft)",
      holding: `${sandLabel} (Allen Coral Atlas 5m)`,
      protection: `Reef-guarded ${cls.toLowerCase()} — check satellite for reef pass`,
      notes: `Auto-detected 5m Allen Coral Atlas ${cls.toLowerCase()} (~${areaHa} ha${nearbySand ? ", confirmed sand benthic patch" : ""}). Visually verify reef pass and coral heads on satellite before entering.`,
    });

    if (results.length >= 30) break;
  }

  return results;
}

async function fetchOverpassArea(
  bounds: GeoBounds,
  existingSpots: readonly PanamaSpot[],
  signal?: AbortSignal,
): Promise<readonly PanamaSpot[]> {
  const midLat = (bounds.south + bounds.north) / 2;
  const midLon = (bounds.west + bounds.east) / 2;
  const halfLat = Math.min(1.75, Math.max(0.08, (bounds.north - bounds.south) / 2));
  const halfLon = Math.min(2.2, Math.max(0.08, (bounds.east - bounds.west) / 2));

  const s = (midLat - halfLat).toFixed(4);
  const w = (midLon - halfLon).toFixed(4);
  const n = (midLat + halfLat).toFixed(4);
  const e = (midLon + halfLon).toFixed(4);
  const bbox = `${s},${w},${n},${e}`;

  const query = `[out:json][timeout:14];(nwr["leisure"~"slipway|marina"](${bbox});nwr["amenity"~"boat_ramp|anchorage"](${bbox});nwr["seamark:type"~"anchorage|anchorage_area|anchor_berth|mooring|harbour|small_craft_facility"](${bbox});nwr["mooring"]["mooring"!="private"](${bbox});nwr["man_made"="pier"]["name"](${bbox}););out center 180;`;

  let lastError: Error | null = null;
  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
          Accept: "application/json",
        },
        body: `data=${encodeURIComponent(query)}`,
        signal,
      });
      if (!res.ok) {
        lastError = new Error(`Overpass HTTP ${res.status}`);
        continue;
      }
      const json = (await res.json()) as { elements?: OverpassElement[] };
      return parseOverpassSpots(json.elements ?? [], existingSpots);
    } catch (err) {
      if (signal?.aborted) throw err;
      lastError = err instanceof Error ? err : new Error("Overpass network failure");
    }
  }

  throw lastError ?? new Error("Unable to reach OpenStreetMap Overpass API");
}

/**
 * Queries Allen Coral Atlas 5m WFS (`CORS: *`) for reef-sheltered lagoon sand pockets
 * inside the active viewport (clamped around center so queries stay fast < 3s).
 */
export async function scanAreaCoralSandPockets(
  bounds: GeoBounds,
  existingSpots: readonly PanamaSpot[] = [],
  signal?: AbortSignal,
): Promise<readonly PanamaSpot[]> {
  const midLat = (bounds.south + bounds.north) / 2;
  const midLon = (bounds.west + bounds.east) / 2;
  const halfLat = Math.min(0.22, Math.max(0.03, (bounds.north - bounds.south) / 2));
  const halfLon = Math.min(0.28, Math.max(0.03, (bounds.east - bounds.west) / 2));
  const bbox = `${(midLon - halfLon).toFixed(4)},${(midLat - halfLat).toFixed(4)},${(midLon + halfLon).toFixed(4)},${(midLat + halfLat).toFixed(4)},EPSG:4326`;

  const geomUrl = `${ACA_WFS_ENDPOINT}?service=WFS&version=2.0.0&request=GetFeature&typeNames=coral-atlas:geomorphic_data_verbose&bbox=${encodeURIComponent(bbox)}&outputFormat=application/json&count=220`;
  const benthUrl = `${ACA_WFS_ENDPOINT}?service=WFS&version=2.0.0&request=GetFeature&typeNames=coral-atlas:benthic_data_verbose&bbox=${encodeURIComponent(bbox)}&outputFormat=application/json&count=220`;

  const [geomRes, benthRes] = await Promise.all([
    fetch(geomUrl, { headers: { Accept: "application/json" }, signal }),
    fetch(benthUrl, { headers: { Accept: "application/json" }, signal }).catch(() => null),
  ]);

  if (!geomRes.ok) {
    throw new Error(`Allen Coral Atlas HTTP ${geomRes.status}`);
  }
  const geomJson = (await geomRes.json()) as { features?: CoralAtlasFeature[] };
  const benthJson =
    benthRes && benthRes.ok ? ((await benthRes.json()) as { features?: CoralAtlasFeature[] }) : { features: [] };

  return parseCoralAtlasSandPockets(geomJson.features ?? [], benthJson.features ?? [], existingSpots);
}

/**
 * Queries OpenStreetMap / OpenSeaMap Overpass API AND Allen Coral Atlas 5m WFS in parallel
 * to discover boat ramps, marinas, moorings, anchorages, and sheltered reef sand pockets.
 */
export async function scanAreaMarineSpots(
  bounds: GeoBounds,
  existingSpots: readonly PanamaSpot[] = [],
  signal?: AbortSignal,
): Promise<readonly PanamaSpot[]> {
  const [osmSettled, acaSettled] = await Promise.allSettled([
    fetchOverpassArea(bounds, existingSpots, signal),
    scanAreaCoralSandPockets(bounds, existingSpots, signal),
  ]);

  const osmSpots = osmSettled.status === "fulfilled" ? osmSettled.value : [];
  const rawAcaSpots = acaSettled.status === "fulfilled" ? acaSettled.value : [];

  if (osmSettled.status === "rejected" && acaSettled.status === "rejected") {
    throw osmSettled.reason instanceof Error
      ? osmSettled.reason
      : new Error("Unable to reach Overpass or Allen Coral Atlas");
  }

  // Deduplicate ACA pockets against newly-found OSM anchorages too
  const dedupedAca = rawAcaSpots.filter(
    p => !osmSpots.some(o => o.category === "anchorage" && haversineDistanceNm(p, o) < 0.22),
  );

  return [...osmSpots, ...dedupedAca];
}
