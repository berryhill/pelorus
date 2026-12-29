/**
 * Core nautical navigation math, safety invariants, content hashing,
 * and portable custody packets (pelorus-custody/v1) modeled after Piton.
 */

export const PELORUS_SAFETY_TRUTH = Object.freeze({
  navigation_advisory: "visual_verification_required" as const,
  official_ecdis: false as const,
  autopilot_actuation: false as const,
  chart_authority: "advisory-planning-only" as const,
});

export type PelorusSafetyTruth = typeof PELORUS_SAFETY_TRUTH;

export const EARTH_RADIUS_NM = 3440.065;
export const KM_PER_NM = 1.852;
export const METERS_PER_NM = 1852;
export const FEET_PER_METER = 3.28084;

export interface LatLon {
  readonly lat: number;
  readonly lon: number;
}

export interface LegMetrics {
  readonly fromId: string;
  readonly toId: string;
  readonly distanceNm: number;
  readonly bearingTrueDeg: number;
  readonly bearingMagDeg: number;
  readonly declinationDeg: number;
  readonly eteHours: number;
  readonly cumulativeNm: number;
  readonly cumulativeHours: number;
  readonly fuelLiters: number;
}

export interface RouteSummary {
  readonly legs: readonly LegMetrics[];
  readonly totalNm: number;
  readonly totalHours: number;
  readonly totalFuelLiters: number;
  readonly waypointCount: number;
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

export function normalizeBearing(deg: number): number {
  const n = ((deg % 360) + 360) % 360;
  return n === 360 ? 0 : n;
}

/**
 * Great-circle distance in nautical miles (WGS84 mean radius 3440.065 NM).
 */
export function haversineDistanceNm(a: LatLon, b: LatLon): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  return EARTH_RADIUS_NM * c;
}

/**
 * Initial great-circle true bearing from point A to point B in degrees [0, 360).
 */
export function initialBearingDeg(a: LatLon, b: LatLon): number {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLon = toRad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return normalizeBearing(toDeg(Math.atan2(y, x)));
}

/**
 * Midpoint along the geodesic/rhumb segment for interactive route splitting.
 */
export function midpointLatLon(a: LatLon, b: LatLon): LatLon {
  return {
    lat: Number(((a.lat + b.lat) / 2).toFixed(6)),
    lon: Number(((a.lon + b.lon) / 2).toFixed(6)),
  };
}

/**
 * Approximate WMM 2025-2027 magnetic declination (degrees; negative = West, positive = East).
 * Calibrated tightly for Panama & Central America (~ -3.5° W in Chiriquí/Bocas to -6.5° W in Darién/San Blas),
 * falling back smoothly to a dipole approximation elsewhere.
 */
export function estimateMagneticDeclinationDeg(lat: number, lon: number): number {
  // Regional WMM2025 linear plane fit covering Costa Rica, Panama & Colombia (lat 1..15, lon -87..-70):
  // Papagayo (10.6, -85.7) ≈ -1.7°, Bocas (9.34, -82.24) ≈ -3.6°, Azuero (7.43, -80.20) ≈ -4.8°,
  // Canal (9.15, -79.75) ≈ -5.2°, San Blas (9.58, -78.73) ≈ -5.9°, Cartagena (10.4, -75.5) ≈ -8.0°.
  if (lat >= 1 && lat <= 15 && lon >= -87 && lon <= -70) {
    const dec = -5.15 - 0.62 * (lon - -79.75) - 0.14 * (lat - 9.0);
    return Number(dec.toFixed(1));
  }
  // Coarse global dipole fallback for routes outside Central America
  const poleLat = toRad(80.9);
  const poleLon = toRad(-72.7);
  const latR = toRad(lat);
  const lonR = toRad(lon);
  const dLon = poleLon - lonR;
  const y = Math.sin(dLon) * Math.cos(poleLat);
  const x = Math.cos(latR) * Math.sin(poleLat) - Math.sin(latR) * Math.cos(poleLat) * Math.cos(dLon);
  const dec = toDeg(Math.atan2(y, x));
  return Number(Math.max(-35, Math.min(35, dec)).toFixed(1));
}

/**
 * Converts True bearing to Magnetic bearing: Magnetic = True - Declination (East +, West -).
 * ("East is least, West is best.")
 */
export function trueToMagneticDeg(trueDeg: number, declinationDeg: number): number {
  return normalizeBearing(trueDeg - declinationDeg);
}

/**
 * Formats latitude or longitude in nautical Degrees Decimal Minutes (DDM),
 * e.g. 07°25.94'N or 080°11.73'W.
 */
export function formatDdm(value: number, axis: "lat" | "lon"): string {
  const hemi = axis === "lat" ? (value >= 0 ? "N" : "S") : value >= 0 ? "E" : "W";
  const abs = Math.abs(value);
  const deg = Math.floor(abs);
  const min = (abs - deg) * 60;
  const degPad = axis === "lat" ? 2 : 3;
  return `${String(deg).padStart(degPad, "0")}°${min.toFixed(2).padStart(5, "0")}'${hemi}`;
}

export function formatCoordDdm(pt: LatLon): string {
  return `${formatDdm(pt.lat, "lat")}  ${formatDdm(pt.lon, "lon")}`;
}

export function formatDurationHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return "0m";
  const totalMin = Math.round(hours * 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${String(m).padStart(2, "0")}m`;
}

export function formatBearing(deg: number): string {
  return `${String(Math.round(normalizeBearing(deg)) % 360).padStart(3, "0")}°`;
}

/**
 * Deterministic canonical JSON stringification (sorted object keys) for SHA-256 content addressing.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter(k => obj[k] !== undefined).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

/**
 * SHA-256 hex digest using WebCrypto subtle with deterministic fallback for minimal runtimes.
 */
export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  }
  // Synchronous-compatible fallback hash (64 hex chars) when subtle crypto is absent
  let h1 = 0x811c9dc5 ^ bytes.length;
  let h2 = 0x9e3779b9 ^ bytes.length;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    h1 = Math.imul(h1 ^ b, 16777619);
    h2 = Math.imul(h2 ^ (b + i), 2246822519);
  }
  const chunk = ((h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0"));
  return chunk.repeat(4).slice(0, 64);
}

/**
 * Compute full route leg-by-leg metrics given ordered waypoints and vessel performance.
 */
export function computeRouteSummary(
  waypoints: readonly (LatLon & { readonly id: string })[],
  cruiseKnots: number,
  fuelLph: number,
): RouteSummary {
  const speed = Math.max(0.5, cruiseKnots);
  const burn = Math.max(0, fuelLph);
  const legs: LegMetrics[] = [];
  let cumulativeNm = 0;
  let cumulativeHours = 0;

  for (let i = 0; i < waypoints.length - 1; i++) {
    const a = waypoints[i];
    const b = waypoints[i + 1];
    const distanceNm = haversineDistanceNm(a, b);
    const bearingTrueDeg = initialBearingDeg(a, b);
    const mid = midpointLatLon(a, b);
    const declinationDeg = estimateMagneticDeclinationDeg(mid.lat, mid.lon);
    const bearingMagDeg = trueToMagneticDeg(bearingTrueDeg, declinationDeg);
    const eteHours = distanceNm / speed;
    cumulativeNm += distanceNm;
    cumulativeHours += eteHours;
    legs.push({
      fromId: a.id,
      toId: b.id,
      distanceNm,
      bearingTrueDeg,
      bearingMagDeg,
      declinationDeg,
      eteHours,
      cumulativeNm,
      cumulativeHours,
      fuelLiters: eteHours * burn,
    });
  }

  return {
    legs,
    totalNm: cumulativeNm,
    totalHours: cumulativeHours,
    totalFuelLiters: cumulativeHours * burn,
    waypointCount: waypoints.length,
  };
}

export function sanitizeSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "voyage";
}

export function makeId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}
