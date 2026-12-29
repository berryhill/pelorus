/**
 * Live 100% free OpenStreetMap / OpenSeaMap Overpass API scanner.
 * Discovers real mapped boat ramps (`leisure=slipway`, `amenity=boat_ramp`),
 * OpenSeaMap anchorages (`seamark:type=anchorage`), harbors, marinas, and piers
 * inside the active map viewport.
 */

import { haversineDistanceNm } from "../domain";
import type { LaunchSurface, PanamaSpot, SpotCategory } from "./panama";
import type { GeoBounds } from "./weather";

const OVERPASS_ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
];

export interface OverpassElement {
  readonly type: "node" | "way" | "relation";
  readonly id: number;
  readonly lat?: number;
  readonly lon?: number;
  readonly center?: { readonly lat: number; readonly lon: number };
  readonly tags?: Record<string, string>;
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

  if (seamark === "anchorage" || seamark === "anchor_berth" || amenity === "anchorage") {
    const cat = tags["seamark:anchorage:category"] ?? "";
    const seabed = tags["seamark:seabed_surface:nature"] ?? "";
    const extras = [
      cat ? `category: ${cat}` : "",
      seabed ? `bottom: ${seabed}` : "",
      tags["seamark:information"] ?? tags.description ?? tags.note ?? "",
    ].filter(Boolean);
    return {
      category: "anchorage",
      defaultLabel: "OpenSeaMap Anchorage",
      depthHint: seabed ? `${seabed} (verify depth)` : "Verify depth & reef clearance",
      notes: extras.join(" · ") || "Mapped OpenSeaMap anchorage.",
    };
  }

  if (leisure === "marina" || seamark === "harbour" || seamark === "small_craft_facility") {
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

function inferPanamaCoast(lat: number, lon: number): "Pacific" | "Caribbean" | "Canal" {
  if (lon >= -80.02 && lon <= -79.45 && lat >= 8.95 && lat <= 9.42) return "Canal";
  if (lat >= 9.05) return "Caribbean";
  return "Pacific";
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
    results.push({
      id: `osm-${el.type}-${el.id}`,
      name: rawName.trim().slice(0, 80),
      region: "OSM Live",
      coast: inferPanamaCoast(lat, lon),
      category: classified.category,
      source: "osm",
      lat: Number(lat.toFixed(6)),
      lon: Number(lon.toFixed(6)),
      depthHint: classified.depthHint,
      notes: classified.notes,
      ...(classified.launchSurface ? { launchSurface: classified.launchSurface } : {}),
    });
  }

  return results;
}

/**
 * Queries OpenStreetMap / OpenSeaMap Overpass API for live anchorages, boat ramps,
 * marinas, harbors, and named piers inside `bounds`.
 */
export async function scanAreaMarineSpots(
  bounds: GeoBounds,
  existingSpots: readonly PanamaSpot[] = [],
  signal?: AbortSignal,
): Promise<readonly PanamaSpot[]> {
  // Clamp huge boxes to at most ~3.5° around viewport center so Overpass responds quickly (<4s)
  const midLat = (bounds.south + bounds.north) / 2;
  const midLon = (bounds.west + bounds.east) / 2;
  const halfLat = Math.min(1.75, Math.max(0.08, (bounds.north - bounds.south) / 2));
  const halfLon = Math.min(2.2, Math.max(0.08, (bounds.east - bounds.west) / 2));

  const s = (midLat - halfLat).toFixed(4);
  const w = (midLon - halfLon).toFixed(4);
  const n = (midLat + halfLat).toFixed(4);
  const e = (midLon + halfLon).toFixed(4);
  const bbox = `${s},${w},${n},${e}`;

  const query = `[out:json][timeout:14];(nwr["leisure"~"slipway|marina"](${bbox});nwr["amenity"~"boat_ramp|anchorage"](${bbox});nwr["seamark:type"~"anchorage|anchor_berth|harbour|small_craft_facility"](${bbox});nwr["man_made"="pier"]["name"](${bbox}););out center 150;`;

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
