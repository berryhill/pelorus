/**
 * Free, zero-API-key live marine conditions engine powered by Open-Meteo:
 * - Wind speed, gusts & direction (kn, meteorological "from" convention)
 * - Total wave, primary swell & wind chop (m, s, meteorological "from" convention)
 * - Ocean current velocity (kn) & set direction (oceanographic "towards" convention)
 * - Sea level / tide height (m MSL) & 48h hourly forecast timeline
 * - Sea surface temperature (°C)
 *
 * Uses Open-Meteo multi-point batching so an entire viewport grid or route loads
 * in just 2 HTTP requests total (~300ms).
 */

import { KM_PER_NM, type LatLon } from "../domain";

export interface MarineConditionsSnapshot {
  readonly timeIso: string;
  readonly windKnots: number | null;
  readonly windGustKnots: number | null;
  /** Meteorological convention: compass degrees wind is blowing FROM (0 = N). */
  readonly windFromDeg: number | null;
  readonly waveHeightM: number | null;
  readonly wavePeriodS: number | null;
  /** Meteorological convention: compass degrees waves arrive FROM. */
  readonly waveFromDeg: number | null;
  readonly swellHeightM: number | null;
  readonly swellPeriodS: number | null;
  /** Meteorological convention: compass degrees primary swell arrives FROM. */
  readonly swellFromDeg: number | null;
  readonly windWaveHeightM: number | null;
  readonly windWavePeriodS: number | null;
  /** Ocean current drift speed in knots (converted from km/h). */
  readonly currentKnots: number | null;
  /** Oceanographic convention: compass degrees current is flowing TOWARDS (set). */
  readonly currentToDeg: number | null;
  /** Total sea level height including tides in meters relative to MSL. */
  readonly seaLevelMsl: number | null;
  readonly waterTempC: number | null;
  readonly seaState: "calm" | "moderate" | "rough" | "unknown";
}

export interface PointMarineWeather extends MarineConditionsSnapshot {
  readonly waypointId: string;
  readonly waypointName: string;
  readonly lat: number;
  readonly lon: number;
  readonly hourly: readonly MarineConditionsSnapshot[];
  readonly tideTrend: "rising" | "falling" | "slack" | "unknown";
  readonly fetchedAt: string;
}

export interface MarineGridNode {
  readonly id: string;
  readonly lat: number;
  readonly lon: number;
  readonly current: MarineConditionsSnapshot;
  readonly hourly: readonly MarineConditionsSnapshot[];
}

export interface MarineGridResult {
  readonly nodes: readonly MarineGridNode[];
  readonly hourlyTimes: readonly string[];
  readonly fetchedAt: string;
}

export interface GeoBounds {
  readonly west: number;
  readonly south: number;
  readonly east: number;
  readonly north: number;
}

export function classifySeaState(
  windKnots: number | null,
  waveHeightM: number | null,
  currentKnots: number | null = null,
): MarineConditionsSnapshot["seaState"] {
  if (windKnots === null && waveHeightM === null && currentKnots === null) return "unknown";
  if ((windKnots ?? 0) >= 22 || (waveHeightM ?? 0) >= 2.2) return "rough";
  if ((windKnots ?? 0) >= 14 || (waveHeightM ?? 0) >= 1.2 || (currentKnots ?? 0) >= 1.8) return "moderate";
  return "calm";
}

/**
 * Computes the along-track ocean current push (+) or drag (-) in knots for a leg
 * heading `courseTrueDeg`, given current speed `currentKnots` flowing TOWARDS `currentToDeg`.
 */
export function computeCurrentAlongTrackKnots(
  courseTrueDeg: number,
  currentKnots: number,
  currentToDeg: number,
): number {
  const diffRad = ((currentToDeg - courseTrueDeg) * Math.PI) / 180;
  return Number((currentKnots * Math.cos(diffRad)).toFixed(2));
}

function asNum(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function kmhToKnots(kmh: number | null): number | null {
  if (kmh === null) return null;
  return Number((kmh / KM_PER_NM).toFixed(2));
}

function normalizeBatchResponse<T>(json: unknown): T[] {
  if (Array.isArray(json)) return json as T[];
  if (json && typeof json === "object") return [json as T];
  return [];
}

interface RawForecastEntry {
  current?: Record<string, unknown>;
  hourly?: Record<string, unknown[]>;
}

interface RawMarineEntry {
  latitude?: number;
  longitude?: number;
  current?: Record<string, unknown>;
  hourly?: Record<string, unknown[]>;
}

function buildSnapshot(
  timeIso: string,
  windKnots: number | null,
  windGustKnots: number | null,
  windFromDeg: number | null,
  waveHeightM: number | null,
  wavePeriodS: number | null,
  waveFromDeg: number | null,
  swellHeightM: number | null,
  swellPeriodS: number | null,
  swellFromDeg: number | null,
  windWaveHeightM: number | null,
  windWavePeriodS: number | null,
  currentKmh: number | null,
  currentToDeg: number | null,
  seaLevelMsl: number | null,
  waterTempC: number | null,
): MarineConditionsSnapshot {
  const currentKnots = kmhToKnots(currentKmh);
  return {
    timeIso,
    windKnots,
    windGustKnots,
    windFromDeg,
    waveHeightM,
    wavePeriodS,
    waveFromDeg,
    swellHeightM,
    swellPeriodS,
    swellFromDeg,
    windWaveHeightM,
    windWavePeriodS,
    currentKnots,
    currentToDeg,
    seaLevelMsl,
    waterTempC,
    seaState: classifySeaState(windKnots, waveHeightM ?? swellHeightM, currentKnots),
  };
}

/**
 * Parses paired Open-Meteo Forecast + Marine batch responses into clean current + 48h hourly snapshots.
 */
export function mergeOpenMeteoPoint(
  windEntry: RawForecastEntry | undefined,
  marineEntry: RawMarineEntry | undefined,
): { current: MarineConditionsSnapshot; hourly: readonly MarineConditionsSnapshot[]; tideTrend: PointMarineWeather["tideTrend"] } {
  const wc = windEntry?.current ?? {};
  const mc = marineEntry?.current ?? {};
  const nowIso = String(mc.time ?? wc.time ?? new Date().toISOString());

  const current = buildSnapshot(
    nowIso,
    asNum(wc.wind_speed_10m),
    asNum(wc.wind_gusts_10m),
    asNum(wc.wind_direction_10m),
    asNum(mc.wave_height),
    asNum(mc.wave_period),
    asNum(mc.wave_direction),
    asNum(mc.swell_wave_height),
    asNum(mc.swell_wave_period),
    asNum(mc.swell_wave_direction),
    asNum(mc.wind_wave_height),
    asNum(mc.wind_wave_period),
    asNum(mc.ocean_current_velocity),
    asNum(mc.ocean_current_direction),
    asNum(mc.sea_level_height_msl),
    asNum(mc.sea_surface_temperature),
  );

  const wh = windEntry?.hourly ?? {};
  const mh = marineEntry?.hourly ?? {};
  const times = (Array.isArray(mh.time) ? mh.time : Array.isArray(wh.time) ? wh.time : []) as string[];

  // Find index closest to current time so hourly[0] starts near "now" and covers +48h forward
  const nowHourPrefix = nowIso.slice(0, 13);
  let startIdx = times.findIndex(t => typeof t === "string" && t.slice(0, 13) >= nowHourPrefix);
  if (startIdx < 0) startIdx = 0;

  const hourly: MarineConditionsSnapshot[] = [];
  const endIdx = Math.min(times.length, startIdx + 49);
  for (let i = startIdx; i < endIdx; i++) {
    hourly.push(
      buildSnapshot(
        String(times[i] ?? ""),
        asNum(wh.wind_speed_10m?.[i]),
        asNum(wh.wind_gusts_10m?.[i]),
        asNum(wh.wind_direction_10m?.[i]),
        asNum(mh.wave_height?.[i]),
        asNum(mh.wave_period?.[i]),
        asNum(mh.wave_direction?.[i]),
        asNum(mh.swell_wave_height?.[i]),
        asNum(mh.swell_wave_period?.[i]),
        asNum(mh.swell_wave_direction?.[i]),
        asNum(mh.wind_wave_height?.[i]),
        asNum(mh.wind_wave_period?.[i]),
        asNum(mh.ocean_current_velocity?.[i]),
        asNum(mh.ocean_current_direction?.[i]),
        asNum(mh.sea_level_height_msl?.[i]),
        current.waterTempC,
      ),
    );
  }

  let tideTrend: PointMarineWeather["tideTrend"] = "unknown";
  if (hourly.length >= 2 && hourly[0].seaLevelMsl !== null && hourly[1].seaLevelMsl !== null) {
    const delta = hourly[1].seaLevelMsl - hourly[0].seaLevelMsl;
    if (delta > 0.04) tideTrend = "rising";
    else if (delta < -0.04) tideTrend = "falling";
    else tideTrend = "slack";
  }

  return { current, hourly, tideTrend };
}

async function fetchBatchedOpenMeteo(
  coords: readonly LatLon[],
  forecastDays = 3,
  signal?: AbortSignal,
): Promise<{ wind: RawForecastEntry[]; marine: RawMarineEntry[] }> {
  if (coords.length === 0) return { wind: [], marine: [] };
  const lats = coords.map(c => c.lat.toFixed(4)).join(",");
  const lons = coords.map(c => c.lon.toFixed(4)).join(",");

  const windUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}` +
    `&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m` +
    `&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m` +
    `&wind_speed_unit=kn&forecast_days=${forecastDays}&timezone=America%2FPanama`;

  const marineUrl =
    `https://marine-api.open-meteo.com/v1/marine?latitude=${lats}&longitude=${lons}` +
    `&current=wave_height,wave_direction,wave_period,wind_wave_height,wind_wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,ocean_current_velocity,ocean_current_direction,sea_surface_temperature,sea_level_height_msl` +
    `&hourly=wave_height,wave_direction,wave_period,wind_wave_height,wind_wave_period,swell_wave_height,swell_wave_direction,swell_wave_period,ocean_current_velocity,ocean_current_direction,sea_level_height_msl` +
    `&forecast_days=${forecastDays}&timezone=America%2FPanama`;

  const [windRes, marineRes] = await Promise.all([
    fetch(windUrl, { signal }).then(r => {
      if (!r.ok) throw new Error(`Wind API HTTP ${r.status}`);
      return r.json();
    }),
    fetch(marineUrl, { signal }).then(r => {
      if (!r.ok) throw new Error(`Marine API HTTP ${r.status}`);
      return r.json();
    }),
  ]);

  return {
    wind: normalizeBatchResponse<RawForecastEntry>(windRes),
    marine: normalizeBatchResponse<RawMarineEntry>(marineRes),
  };
}

function pickSamplePoints<T extends LatLon & { readonly id: string; readonly name: string }>(
  waypoints: readonly T[],
  maxSamples = 10,
): readonly T[] {
  if (waypoints.length <= maxSamples) return waypoints;
  const result: T[] = [];
  for (let i = 0; i < maxSamples; i++) {
    const idx = Math.round((i * (waypoints.length - 1)) / (maxSamples - 1));
    result.push(waypoints[idx]);
  }
  return result;
}

/**
 * Fetches batched live Wind, Swell, Ocean Current & Tide data for route waypoints (2 requests total).
 */
export async function fetchRouteMarineWeather(
  waypoints: readonly (LatLon & { readonly id: string; readonly name: string })[],
  signal?: AbortSignal,
): Promise<readonly PointMarineWeather[]> {
  const sample = pickSamplePoints(waypoints, 10);
  if (sample.length === 0) return [];
  const { wind, marine } = await fetchBatchedOpenMeteo(sample, 3, signal);
  const fetchedAt = new Date().toISOString();

  return sample.map((wp, idx) => {
    const merged = mergeOpenMeteoPoint(wind[idx], marine[idx]);
    return {
      waypointId: wp.id,
      waypointName: wp.name,
      lat: wp.lat,
      lon: wp.lon,
      ...merged.current,
      hourly: merged.hourly,
      tideTrend: merged.tideTrend,
      fetchedAt,
    };
  });
}

/**
 * Samples a clean ocean-only grid of live Wind, Ocean Current, and Primary Swell vectors
 * covering the visible map bounds (typically 6x5 = 30 points in 2 batched requests).
 * Automatically omits inland land cells where marine model values are null.
 */
export async function fetchViewportMarineGrid(
  bounds: GeoBounds,
  cols = 6,
  rows = 5,
  signal?: AbortSignal,
): Promise<MarineGridResult> {
  const west = Math.max(-179, bounds.west);
  const east = Math.min(179, bounds.east);
  const south = Math.max(-80, bounds.south);
  const north = Math.min(80, bounds.north);

  const latSpan = Math.max(0.15, north - south);
  const lonSpan = Math.max(0.15, east - west);

  const coords: LatLon[] = [];
  for (let r = 0; r < rows; r++) {
    const lat = south + ((r + 0.5) / rows) * latSpan;
    for (let c = 0; c < cols; c++) {
      const lon = west + ((c + 0.5) / cols) * lonSpan;
      coords.push({ lat: Number(lat.toFixed(4)), lon: Number(lon.toFixed(4)) });
    }
  }

  const { wind, marine } = await fetchBatchedOpenMeteo(coords, 3, signal);
  const fetchedAt = new Date().toISOString();
  const nodes: MarineGridNode[] = [];
  let hourlyTimes: readonly string[] = [];

  const seenSnappedCells = new Set<string>();
  coords.forEach((pt, idx) => {
    const marineEntry = marine[idx];
    const merged = mergeOpenMeteoPoint(wind[idx], marineEntry);
    // Keep only marine/water cells (skip inland points where wave/swell/current are null
    // OR where Open-Meteo snapped an inland coordinate far away to a coastal grid cell)
    const isWater =
      merged.current.waveHeightM !== null ||
      merged.current.swellHeightM !== null ||
      merged.current.currentKnots !== null;
    if (!isWater) return;

    const snapLat = typeof marineEntry?.latitude === "number" ? marineEntry.latitude : pt.lat;
    const snapLon = typeof marineEntry?.longitude === "number" ? marineEntry.longitude : pt.lon;
    const snapDistDeg = Math.hypot(snapLat - pt.lat, snapLon - pt.lon);
    if (snapDistDeg > 0.085) return;

    const cellKey = `${snapLat.toFixed(2)},${snapLon.toFixed(2)}`;
    if (seenSnappedCells.has(cellKey)) return;
    seenSnappedCells.add(cellKey);

    if (hourlyTimes.length === 0 && merged.hourly.length > 0) {
      hourlyTimes = merged.hourly.map(h => h.timeIso);
    }
    nodes.push({
      id: `grid-${idx}`,
      lat: snapLat,
      lon: snapLon,
      current: merged.current,
      hourly: merged.hourly,
    });
  });

  return { nodes, hourlyTimes, fetchedAt };
}

export function formatCompassCardinal(deg: number | null): string {
  if (deg === null) return "—";
  const dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
  const idx = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return dirs[idx];
}
