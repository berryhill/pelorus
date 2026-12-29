/**
 * Zero-dependency GPX 1.1, GeoJSON, KML, and Float Plan CSV
 * import/export for interoperability with Navionics, OsmAnd,
 * Google Earth, and marine chartplotters (Garmin/Raymarine/Simrad).
 */

import {
  computeRouteSummary,
  formatBearing,
  formatDdm,
  formatDurationHours,
  makeId,
  PELORUS_SAFETY_TRUTH,
} from "../domain";
import { inferRegionalCoast, type PanamaSpot, type SpotCategory } from "./panama";
import { resolveSpotProvenance, type SpotFieldReview } from "./provenance";
import type { HazardPin, RouteWaypoint, VoyageStateSpec, WaypointKind } from "./source";

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function csvCell(value: string | number): string {
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Exports active voyage as standard GPX 1.1 (<wpt> + <rte>) compatible with
 * Navionics, OsmAnd, OpenCPN, Garmin, Raymarine, Simrad, and B&G.
 */
export function exportVoyageGpx(voyageName: string, state: VoyageStateSpec): string {
  const now = new Date().toISOString();
  const wptLines = state.waypoints.map(wp => {
    const desc = wp.notes ? `<desc>${escapeXml(wp.notes)}</desc>` : "";
    return `  <wpt lat="${wp.lat.toFixed(6)}" lon="${wp.lon.toFixed(6)}"><name>${escapeXml(wp.name)}</name><sym>${escapeXml(wp.kind)}</sym>${desc}</wpt>`;
  });
  const hazardLines = state.hazards.map(hz => {
    const desc = hz.notes ? `<desc>${escapeXml(hz.notes)}</desc>` : "";
    return `  <wpt lat="${hz.lat.toFixed(6)}" lon="${hz.lon.toFixed(6)}"><name>${escapeXml(`[${hz.severity.toUpperCase()}] ${hz.label}`)}</name><sym>Danger</sym>${desc}</wpt>`;
  });
  const rtepts = state.waypoints.map(wp => {
    const desc = wp.notes ? `<desc>${escapeXml(wp.notes)}</desc>` : "";
    return `    <rtept lat="${wp.lat.toFixed(6)}" lon="${wp.lon.toFixed(6)}"><name>${escapeXml(wp.name)}</name>${desc}</rtept>`;
  });

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="Pelorus (advisory-only; official_ecdis=false)" xmlns="http://www.topografix.com/GPX/1/1">`,
    `  <metadata>`,
    `    <name>${escapeXml(voyageName)}</name>`,
    `    <desc>${escapeXml(state.notes || "Advisory voyage route exported from Pelorus. Visual verification required.")}</desc>`,
    `    <time>${now}</time>`,
    `  </metadata>`,
    ...wptLines,
    ...hazardLines,
    `  <rte>`,
    `    <name>${escapeXml(voyageName)}</name>`,
    ...rtepts,
    `  </rte>`,
    `</gpx>`,
    "",
  ].join("\n");
}

/**
 * Exports active voyage as RFC 7946 GeoJSON FeatureCollection.
 */
export function exportVoyageGeoJson(voyageName: string, state: VoyageStateSpec): string {
  const summary = computeRouteSummary(state.waypoints, state.vessel.cruiseKnots, state.vessel.fuelLph);
  const features: unknown[] = [];

  if (state.waypoints.length >= 2) {
    features.push({
      type: "Feature",
      properties: {
        kind: "route",
        name: voyageName,
        totalNm: Number(summary.totalNm.toFixed(2)),
        totalHours: Number(summary.totalHours.toFixed(2)),
        vessel: state.vessel.name,
        cruiseKnots: state.vessel.cruiseKnots,
        safety: PELORUS_SAFETY_TRUTH,
      },
      geometry: {
        type: "LineString",
        coordinates: state.waypoints.map(wp => [wp.lon, wp.lat]),
      },
    });
  }

  state.waypoints.forEach((wp, index) => {
    features.push({
      type: "Feature",
      properties: {
        kind: wp.kind,
        order: index + 1,
        id: wp.id,
        name: wp.name,
        notes: wp.notes ?? "",
      },
      geometry: {
        type: "Point",
        coordinates: [wp.lon, wp.lat],
      },
    });
  });

  state.hazards.forEach(hz => {
    features.push({
      type: "Feature",
      properties: {
        kind: "hazard",
        severity: hz.severity,
        id: hz.id,
        name: hz.label,
        notes: hz.notes ?? "",
      },
      geometry: {
        type: "Point",
        coordinates: [hz.lon, hz.lat],
      },
    });
  });

  return JSON.stringify({ type: "FeatureCollection", name: voyageName, features }, null, 2);
}

/**
 * Exports active voyage as Google Earth KML 2.2.
 */
export function exportVoyageKml(voyageName: string, state: VoyageStateSpec): string {
  const coords = state.waypoints.map(wp => `${wp.lon.toFixed(6)},${wp.lat.toFixed(6)},0`).join(" ");
  const placemarks = state.waypoints.map(
    (wp, idx) =>
      `    <Placemark><name>${escapeXml(`${idx + 1}. ${wp.name}`)}</name><description>${escapeXml(wp.notes ?? "")}</description><Point><coordinates>${wp.lon.toFixed(6)},${wp.lat.toFixed(6)},0</coordinates></Point></Placemark>`,
  );

  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<kml xmlns="http://www.opengis.net/kml/2.2">`,
    `  <Document>`,
    `    <name>${escapeXml(voyageName)}</name>`,
    `    <Style id="routeLine"><LineStyle><color>ffffd859</color><width>3</width></LineStyle></Style>`,
    state.waypoints.length >= 2
      ? `    <Placemark><name>${escapeXml(voyageName)} Route</name><styleUrl>#routeLine</styleUrl><LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString></Placemark>`
      : "",
    ...placemarks,
    `  </Document>`,
    `</kml>`,
    "",
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Exports RFC-4180 CSV Float Plan & Leg Table.
 */
export function exportFloatPlanCsv(voyageName: string, state: VoyageStateSpec): string {
  const summary = computeRouteSummary(state.waypoints, state.vessel.cruiseKnots, state.vessel.fuelLph);
  const header = [
    "Leg",
    "From",
    "To",
    "To_Lat_DDM",
    "To_Lon_DDM",
    "Distance_NM",
    "Bearing_True",
    "Bearing_Mag",
    "Declination_Deg",
    "Leg_ETE",
    "Cum_NM",
    "Cum_ETE",
    "Est_Fuel_L",
  ];
  const rows: string[] = [
    `# Pelorus Float Plan: ${voyageName} | Vessel: ${state.vessel.name} (${state.vessel.cruiseKnots} kn, draft ${state.vessel.draftMeters}m) | Advisory only (official_ecdis=false)`,
    header.map(csvCell).join(","),
  ];
  summary.legs.forEach((leg, i) => {
    const fromWp = state.waypoints[i];
    const toWp = state.waypoints[i + 1];
    rows.push(
      [
        i + 1,
        fromWp.name,
        toWp.name,
        formatDdm(toWp.lat, "lat"),
        formatDdm(toWp.lon, "lon"),
        leg.distanceNm.toFixed(2),
        formatBearing(leg.bearingTrueDeg),
        formatBearing(leg.bearingMagDeg),
        leg.declinationDeg.toFixed(1),
        formatDurationHours(leg.eteHours),
        leg.cumulativeNm.toFixed(2),
        formatDurationHours(leg.cumulativeHours),
        leg.fuelLiters.toFixed(1),
      ]
        .map(csvCell)
        .join(","),
    );
  });
  return `${rows.join("\n")}\n`;
}

export interface ImportedRouteData {
  readonly name: string;
  readonly waypoints: readonly RouteWaypoint[];
  readonly hazards: readonly HazardPin[];
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function extractXmlTag(block: string, tag: string): string {
  const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return match ? unescapeXml(match[1].trim()) : "";
}

function inferKind(sym: string): WaypointKind {
  const s = sym.toLowerCase();
  if (s.includes("launch") || s.includes("ramp")) return "launch";
  if (s.includes("anchor")) return "anchorage";
  if (s.includes("marina") || s.includes("harbor")) return "marina";
  if (s.includes("reef") || s.includes("rock")) return "reef";
  if (s.includes("fuel")) return "fuel";
  if (s.includes("pass") || s.includes("channel")) return "pass";
  return "waypoint";
}

/**
 * Parses GPX 1.1 (<rtept>, <trkpt>, or <wpt>), GeoJSON, or KML into Pelorus waypoints & hazards.
 */
export function parseImportedRouteFile(filename: string, content: string): ImportedRouteData {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  const trimmed = content.trim();
  const baseName = filename.replace(/\.[^.]+$/, "").trim() || "Imported Route";

  if (ext === "geojson" || ext === "json" || trimmed.startsWith("{")) {
    const json = JSON.parse(trimmed) as {
      name?: string;
      type?: string;
      features?: Array<{
        properties?: Record<string, unknown>;
        geometry?: { type?: string; coordinates?: unknown };
      }>;
    };
    const waypoints: RouteWaypoint[] = [];
    const hazards: HazardPin[] = [];
    const features = Array.isArray(json.features) ? json.features : [];
    for (const f of features) {
      const g = f.geometry;
      const p = f.properties ?? {};
      if (!g) continue;
      if (g.type === "LineString" && Array.isArray(g.coordinates)) {
        (g.coordinates as number[][]).forEach((coord, idx) => {
          if (coord.length >= 2 && Number.isFinite(coord[0]) && Number.isFinite(coord[1])) {
            waypoints.push({
              id: makeId("wp"),
              name: `WP ${idx + 1}`,
              lon: Number(coord[0].toFixed(6)),
              lat: Number(coord[1].toFixed(6)),
              kind: "waypoint",
            });
          }
        });
      } else if (g.type === "Point" && Array.isArray(g.coordinates)) {
        const [lon, lat] = g.coordinates as number[];
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        if (p.kind === "hazard") {
          hazards.push({
            id: makeId("hz"),
            label: String(p.name ?? p.label ?? "Hazard"),
            lat: Number(lat.toFixed(6)),
            lon: Number(lon.toFixed(6)),
            severity: p.severity === "danger" || p.severity === "info" ? p.severity : "caution",
            notes: typeof p.notes === "string" ? p.notes : undefined,
          });
        } else if (waypoints.length === 0 || features.every(x => x.geometry?.type === "Point")) {
          waypoints.push({
            id: makeId("wp"),
            name: String(p.name ?? `WP ${waypoints.length + 1}`),
            lat: Number(lat.toFixed(6)),
            lon: Number(lon.toFixed(6)),
            kind: inferKind(String(p.kind ?? "")),
            notes: typeof p.notes === "string" ? p.notes : undefined,
          });
        }
      }
    }
    if (waypoints.length === 0) throw new Error("No route coordinates found in GeoJSON");
    return { name: json.name || baseName, waypoints: waypoints.slice(0, 500), hazards };
  }

  if (ext === "kml" || trimmed.includes("<kml")) {
    const docName = extractXmlTag(trimmed, "name") || baseName;
    const waypoints: RouteWaypoint[] = [];
    const lineMatch = trimmed.match(/<LineString[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>/i);
    if (lineMatch) {
      const tuples = lineMatch[1].trim().split(/\s+/);
      tuples.forEach((tuple, idx) => {
        const [lonStr, latStr] = tuple.split(",");
        const lon = Number(lonStr);
        const lat = Number(latStr);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          waypoints.push({ id: makeId("wp"), name: `WP ${idx + 1}`, lat: Number(lat.toFixed(6)), lon: Number(lon.toFixed(6)), kind: "waypoint" });
        }
      });
    } else {
      const pmRegex = /<Placemark[\s\S]*?<\/Placemark>/gi;
      const matches = trimmed.match(pmRegex) ?? [];
      for (const pm of matches) {
        const coordStr = extractXmlTag(pm, "coordinates");
        const [lonStr, latStr] = coordStr.split(",");
        const lon = Number(lonStr);
        const lat = Number(latStr);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          waypoints.push({
            id: makeId("wp"),
            name: extractXmlTag(pm, "name") || `WP ${waypoints.length + 1}`,
            lat: Number(lat.toFixed(6)),
            lon: Number(lon.toFixed(6)),
            kind: "waypoint",
            notes: extractXmlTag(pm, "description") || undefined,
          });
        }
      }
    }
    if (waypoints.length === 0) throw new Error("No coordinates found in KML");
    return { name: docName, waypoints: waypoints.slice(0, 500), hazards: [] };
  }

  // Default: GPX 1.1 parsing (<rtept>, fallback <trkpt>, fallback <wpt>)
  const routeName = extractXmlTag(trimmed, "name") || baseName;
  const parseTagPoints = (tag: string): RouteWaypoint[] => {
    const out: RouteWaypoint[] = [];
    const re = new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)<\\/${tag}>|<${tag}\\b([^>]*)\\/>`, "gi");
    let m: RegExpExecArray | null;
    while ((m = re.exec(trimmed)) !== null) {
      const attrs = m[1] || m[3] || "";
      const body = m[2] || "";
      const latM = attrs.match(/lat=["']([^"']+)["']/i);
      const lonM = attrs.match(/lon=["']([^"']+)["']/i);
      if (!latM || !lonM) continue;
      const lat = Number(latM[1]);
      const lon = Number(lonM[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const name = extractXmlTag(body, "name") || `WP ${out.length + 1}`;
      const sym = extractXmlTag(body, "sym");
      const desc = extractXmlTag(body, "desc") || extractXmlTag(body, "cmt");
      out.push({
        id: makeId("wp"),
        name,
        lat: Number(lat.toFixed(6)),
        lon: Number(lon.toFixed(6)),
        kind: inferKind(sym),
        notes: desc || undefined,
      });
    }
    return out;
  };

  let waypoints = parseTagPoints("rtept");
  if (waypoints.length === 0) waypoints = parseTagPoints("trkpt");
  if (waypoints.length === 0) waypoints = parseTagPoints("wpt");
  if (waypoints.length === 0) {
    throw new Error("No GPX <rtept>, <trkpt>, or <wpt> coordinates found");
  }
  return { name: routeName, waypoints: waypoints.slice(0, 500), hazards: [] };
}

export function exportSpotsGpx(
  spots: readonly PanamaSpot[],
  reviews: Readonly<Record<string, SpotFieldReview>> = {},
): string {
  const now = new Date().toISOString();
  const wpts = spots.map(s => {
    const prov = resolveSpotProvenance(s, reviews[s.id]);
    const primaryUrl = prov.sources.find(src => src.url)?.url;
    const desc = [
      `[${prov.shortLabel}]`,
      s.depthHint,
      s.launchSurface,
      s.holding,
      s.notes,
      prov.fieldReview?.note ? `Field note: ${prov.fieldReview.note}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const linkTag = primaryUrl ? `<link href="${escapeXml(primaryUrl)}" />` : "";
    return `  <wpt lat="${s.lat.toFixed(6)}" lon="${s.lon.toFixed(6)}"><name>${escapeXml(s.name)}</name><sym>${escapeXml(s.category)}</sym><desc>${escapeXml(desc)}</desc>${linkTag}</wpt>`;
  });
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<gpx version="1.1" creator="Pelorus Saved Anchorages & Launches" xmlns="http://www.topografix.com/GPX/1/1">`,
    `  <metadata><name>Pelorus Anchorages &amp; Launches</name><time>${now}</time></metadata>`,
    ...wpts,
    `</gpx>`,
    "",
  ].join("\n");
}

/**
 * Parses a community GPX / KML / GeoJSON anchorage or boat-launch pack into reusable PanamaSpot entries.
 */
export function parseSpotsPackFile(filename: string, content: string): readonly PanamaSpot[] {
  const parsed = parseImportedRouteFile(filename, content);
  return parsed.waypoints.map(wp => {
    const category: SpotCategory =
      wp.kind === "launch" ? "launch" : wp.kind === "marina" ? "marina" : "anchorage";
    const coast: PanamaSpot["coast"] = inferRegionalCoast(wp.lat, wp.lon);
    return {
      id: makeId("spot"),
      name: wp.name,
      region: "Imported GPX",
      coast,
      category,
      source: "user",
      lat: wp.lat,
      lon: wp.lon,
      depthHint: "Imported waypoint (verify visually)",
      notes: wp.notes || `Imported from ${filename}`,
    };
  });
}

export function triggerTextDownload(filename: string, content: string, mime = "text/plain;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
