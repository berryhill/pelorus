/**
 * Canonical Voyage document source format (`browser-typescript/v1`),
 * modeled directly on Piton's `src/terrain/source.ts`.
 * Keeps authored route custody clean, deterministic, and tiny (< 5 KB per voyage),
 * while heavy offline chart tiles live in IndexedDB blob storage.
 */

import { canonicalJson } from "../domain";

export const VOYAGE_SOURCE_HEADER = "// Pelorus browser-typescript/v1; units=nm; voyage source";

export type ChartBaseLayer = "satellite" | "ocean" | "osm";

export type WaypointKind = "waypoint" | "launch" | "anchorage" | "marina" | "reef" | "fuel" | "pass";

export interface VesselProfile {
  readonly name: string;
  readonly cruiseKnots: number; // 1..60 kn
  readonly draftMeters: number; // 0.2..15 m
  readonly fuelLph: number; // 0..500 L/hr (0 for sailboat under sail)
}

export interface RouteWaypoint {
  readonly id: string;
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly kind: WaypointKind;
  readonly notes?: string;
}

export interface HazardPin {
  readonly id: string;
  readonly label: string;
  readonly lat: number;
  readonly lon: number;
  readonly severity: "info" | "caution" | "danger";
  readonly notes?: string;
}

export interface ChartDisplaySettings {
  readonly baseLayer: ChartBaseLayer;
  readonly satelliteBlend: number; // 0..1 when ocean+satellite hybrid blend is active
  readonly showSeamarks: boolean; // OpenSeaMap buoys/lights/TSS
  readonly showOceanContours: boolean; // Esri Ocean bathymetry reference labels & contours
  readonly showCoralBenthic: boolean; // Allen Coral Atlas 5m reef/sand/seagrass benthic overlay
  readonly showLaunches: boolean; // Built-in Panama boat ramps & beach launches
  readonly showAnchorages: boolean; // Built-in Panama anchorages & marinas
  readonly showLegLabels: boolean; // On-map NM & °M callouts
  readonly showWindOverlay: boolean; // Live Open-Meteo wind vectors on chart
  readonly showCurrentOverlay: boolean; // Live Copernicus/Open-Meteo ocean current vectors
  readonly showSwellOverlay: boolean; // Live primary swell height/period/direction vectors
  readonly bearingMode: "magnetic" | "true";
}

export interface VoyageStateSpec {
  readonly vessel: VesselProfile;
  readonly waypoints: readonly RouteWaypoint[];
  readonly hazards: readonly HazardPin[];
  readonly display: ChartDisplaySettings;
  readonly notes: string;
}

export const DEFAULT_VESSEL_PROFILE: VesselProfile = Object.freeze({
  name: "Coastal Cruiser",
  cruiseKnots: 7.5,
  draftMeters: 1.5,
  fuelLph: 12,
});

export const DEFAULT_CHART_DISPLAY: ChartDisplaySettings = Object.freeze({
  baseLayer: "satellite",
  satelliteBlend: 0.72,
  showSeamarks: true,
  showOceanContours: true,
  showCoralBenthic: false,
  showLaunches: true,
  showAnchorages: true,
  showLegLabels: true,
  showWindOverlay: true,
  showCurrentOverlay: true,
  showSwellOverlay: true,
  bearingMode: "magnetic",
});

export const EMPTY_VOYAGE_SPEC: VoyageStateSpec = Object.freeze({
  vessel: DEFAULT_VESSEL_PROFILE,
  waypoints: [],
  hazards: [],
  display: DEFAULT_CHART_DISPLAY,
  notes: "",
});

const VALID_BASE_LAYERS = new Set<ChartBaseLayer>(["satellite", "ocean", "osm"]);
const VALID_WP_KINDS = new Set<WaypointKind>(["waypoint", "launch", "anchorage", "marina", "reef", "fuel", "pass"]);
const VALID_SEVERITIES = new Set<HazardPin["severity"]>(["info", "caution", "danger"]);

function finiteRange(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Invalid ${label}: expected number in [${min}, ${max}]`);
  }
  return value;
}

function cleanText(value: unknown, maxLen: number, fallback = ""): string {
  if (typeof value !== "string") return fallback;
  return value.trim().slice(0, maxLen);
}

export function validateVoyageStateSpec(input: unknown): VoyageStateSpec {
  if (!input || typeof input !== "object") {
    throw new Error("Voyage state must be an object");
  }
  const raw = input as Partial<VoyageStateSpec>;

  const vRaw = raw.vessel ?? DEFAULT_VESSEL_PROFILE;
  const vessel: VesselProfile = {
    name: cleanText(vRaw.name, 64, DEFAULT_VESSEL_PROFILE.name) || DEFAULT_VESSEL_PROFILE.name,
    cruiseKnots: Number(finiteRange(vRaw.cruiseKnots ?? DEFAULT_VESSEL_PROFILE.cruiseKnots, 0.5, 65, "vessel.cruiseKnots").toFixed(2)),
    draftMeters: Number(finiteRange(vRaw.draftMeters ?? DEFAULT_VESSEL_PROFILE.draftMeters, 0.1, 25, "vessel.draftMeters").toFixed(2)),
    fuelLph: Number(finiteRange(vRaw.fuelLph ?? DEFAULT_VESSEL_PROFILE.fuelLph, 0, 1000, "vessel.fuelLph").toFixed(2)),
  };

  if (!Array.isArray(raw.waypoints) || raw.waypoints.length > 500) {
    throw new Error("waypoints must be an array of at most 500 waypoints");
  }
  const seenWp = new Set<string>();
  const waypoints: RouteWaypoint[] = raw.waypoints.map((wp, idx) => {
    if (!wp || typeof wp !== "object") throw new Error(`Invalid waypoint at index ${idx}`);
    const id = cleanText(wp.id, 64) || `wp-${idx + 1}`;
    if (seenWp.has(id)) throw new Error(`Duplicate waypoint id: ${id}`);
    seenWp.add(id);
    const lat = Number(finiteRange(wp.lat, -85, 85, `waypoints[${idx}].lat`).toFixed(6));
    const lon = Number(finiteRange(wp.lon, -180, 180, `waypoints[${idx}].lon`).toFixed(6));
    const kind: WaypointKind = VALID_WP_KINDS.has(wp.kind) ? wp.kind : "waypoint";
    const name = cleanText(wp.name, 80) || `WP ${idx + 1}`;
    const notes = cleanText(wp.notes, 300);
    return notes ? { id, name, lat, lon, kind, notes } : { id, name, lat, lon, kind };
  });

  const hazardsRaw = Array.isArray(raw.hazards) ? raw.hazards : [];
  if (hazardsRaw.length > 200) throw new Error("Too many hazard pins (max 200)");
  const seenHz = new Set<string>();
  const hazards: HazardPin[] = hazardsRaw.map((hz, idx) => {
    if (!hz || typeof hz !== "object") throw new Error(`Invalid hazard at index ${idx}`);
    const id = cleanText(hz.id, 64) || `hz-${idx + 1}`;
    if (seenHz.has(id)) throw new Error(`Duplicate hazard id: ${id}`);
    seenHz.add(id);
    const lat = Number(finiteRange(hz.lat, -85, 85, `hazards[${idx}].lat`).toFixed(6));
    const lon = Number(finiteRange(hz.lon, -180, 180, `hazards[${idx}].lon`).toFixed(6));
    const severity: HazardPin["severity"] = VALID_SEVERITIES.has(hz.severity) ? hz.severity : "caution";
    const label = cleanText(hz.label, 80) || `Hazard ${idx + 1}`;
    const notes = cleanText(hz.notes, 300);
    return notes ? { id, label, lat, lon, severity, notes } : { id, label, lat, lon, severity };
  });

  const dRaw = raw.display ?? DEFAULT_CHART_DISPLAY;
  const display: ChartDisplaySettings = {
    baseLayer: VALID_BASE_LAYERS.has(dRaw.baseLayer) ? dRaw.baseLayer : DEFAULT_CHART_DISPLAY.baseLayer,
    satelliteBlend: Number(finiteRange(dRaw.satelliteBlend ?? DEFAULT_CHART_DISPLAY.satelliteBlend, 0, 1, "display.satelliteBlend").toFixed(2)),
    showSeamarks: typeof dRaw.showSeamarks === "boolean" ? dRaw.showSeamarks : DEFAULT_CHART_DISPLAY.showSeamarks,
    showOceanContours: typeof dRaw.showOceanContours === "boolean" ? dRaw.showOceanContours : DEFAULT_CHART_DISPLAY.showOceanContours,
    showCoralBenthic: typeof dRaw.showCoralBenthic === "boolean" ? dRaw.showCoralBenthic : DEFAULT_CHART_DISPLAY.showCoralBenthic,
    showLaunches: typeof dRaw.showLaunches === "boolean" ? dRaw.showLaunches : DEFAULT_CHART_DISPLAY.showLaunches,
    showAnchorages: typeof dRaw.showAnchorages === "boolean" ? dRaw.showAnchorages : DEFAULT_CHART_DISPLAY.showAnchorages,
    showLegLabels: typeof dRaw.showLegLabels === "boolean" ? dRaw.showLegLabels : DEFAULT_CHART_DISPLAY.showLegLabels,
    showWindOverlay: typeof dRaw.showWindOverlay === "boolean" ? dRaw.showWindOverlay : DEFAULT_CHART_DISPLAY.showWindOverlay,
    showCurrentOverlay: typeof dRaw.showCurrentOverlay === "boolean" ? dRaw.showCurrentOverlay : DEFAULT_CHART_DISPLAY.showCurrentOverlay,
    showSwellOverlay: typeof dRaw.showSwellOverlay === "boolean" ? dRaw.showSwellOverlay : DEFAULT_CHART_DISPLAY.showSwellOverlay,
    bearingMode: dRaw.bearingMode === "true" ? "true" : "magnetic",
  };

  return {
    vessel,
    waypoints,
    hazards,
    display,
    notes: cleanText(raw.notes, 2000),
  };
}

/**
 * Serializes a validated VoyageStateSpec into canonical Pelorus browser-typescript/v1 source text.
 */
export function writeVoyageSource(spec: VoyageStateSpec): string {
  const valid = validateVoyageStateSpec(spec);
  return `${VOYAGE_SOURCE_HEADER}\nexport const voyage = ${canonicalJson(valid)};\n`;
}

/**
 * Parses canonical Pelorus voyage source back into a validated VoyageStateSpec.
 */
export function readVoyageState(source: string): VoyageStateSpec {
  const lines = source.trim().split("\n");
  if (lines[0] !== VOYAGE_SOURCE_HEADER) {
    throw new Error("Invalid Pelorus voyage source header");
  }
  const body = lines.slice(1).join("\n").trim();
  const prefix = "export const voyage = ";
  if (!body.startsWith(prefix) || !body.endsWith(";")) {
    throw new Error("Malformed Pelorus voyage source body");
  }
  const parsed = JSON.parse(body.slice(prefix.length, -1)) as unknown;
  return validateVoyageStateSpec(parsed);
}
