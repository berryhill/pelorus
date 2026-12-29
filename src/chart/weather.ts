/**
 * Free, zero-API-key marine weather client powered by Open-Meteo
 * (Marine API for swell/waves + Forecast API for 10m wind & gusts).
 */

import type { LatLon } from "../domain";

export interface PointMarineWeather {
  readonly waypointId: string;
  readonly waypointName: string;
  readonly lat: number;
  readonly lon: number;
  readonly windKnots: number | null;
  readonly windGustKnots: number | null;
  readonly windDirDeg: number | null;
  readonly waveHeightM: number | null;
  readonly wavePeriodS: number | null;
  readonly waveDirDeg: number | null;
  readonly seaState: "calm" | "moderate" | "rough" | "unknown";
  readonly fetchedAt: string;
}

function classifySeaState(windKnots: number | null, waveHeightM: number | null): PointMarineWeather["seaState"] {
  if (windKnots === null && waveHeightM === null) return "unknown";
  if ((windKnots ?? 0) >= 22 || (waveHeightM ?? 0) >= 2.2) return "rough";
  if ((windKnots ?? 0) >= 14 || (waveHeightM ?? 0) >= 1.2) return "moderate";
  return "calm";
}

function pickSamplePoints<T extends LatLon & { readonly id: string; readonly name: string }>(
  waypoints: readonly T[],
  maxSamples = 8,
): readonly T[] {
  if (waypoints.length <= maxSamples) return waypoints;
  const result: T[] = [];
  for (let i = 0; i < maxSamples; i++) {
    const idx = Math.round((i * (waypoints.length - 1)) / (maxSamples - 1));
    result.push(waypoints[idx]);
  }
  return result;
}

async function fetchSinglePointWeather(
  wp: LatLon & { readonly id: string; readonly name: string },
  signal?: AbortSignal,
): Promise<PointMarineWeather> {
  const lat = wp.lat.toFixed(4);
  const lon = wp.lon.toFixed(4);
  const windUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=kn`;
  const marineUrl = `https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}&current=wave_height,wave_direction,wave_period`;

  const [windRes, marineRes] = await Promise.allSettled([
    fetch(windUrl, { signal }).then(r => (r.ok ? r.json() : null)),
    fetch(marineUrl, { signal }).then(r => (r.ok ? r.json() : null)),
  ]);

  const windData = windRes.status === "fulfilled" ? (windRes.value as { current?: Record<string, number> } | null) : null;
  const marineData = marineRes.status === "fulfilled" ? (marineRes.value as { current?: Record<string, number> } | null) : null;

  const windKnots = typeof windData?.current?.wind_speed_10m === "number" ? windData.current.wind_speed_10m : null;
  const windGustKnots = typeof windData?.current?.wind_gusts_10m === "number" ? windData.current.wind_gusts_10m : null;
  const windDirDeg = typeof windData?.current?.wind_direction_10m === "number" ? windData.current.wind_direction_10m : null;
  const waveHeightM = typeof marineData?.current?.wave_height === "number" ? marineData.current.wave_height : null;
  const wavePeriodS = typeof marineData?.current?.wave_period === "number" ? marineData.current.wave_period : null;
  const waveDirDeg = typeof marineData?.current?.wave_direction === "number" ? marineData.current.wave_direction : null;

  return {
    waypointId: wp.id,
    waypointName: wp.name,
    lat: wp.lat,
    lon: wp.lon,
    windKnots,
    windGustKnots,
    windDirDeg,
    waveHeightM,
    wavePeriodS,
    waveDirDeg,
    seaState: classifySeaState(windKnots, waveHeightM),
    fetchedAt: new Date().toISOString(),
  };
}

export async function fetchRouteMarineWeather(
  waypoints: readonly (LatLon & { readonly id: string; readonly name: string })[],
  signal?: AbortSignal,
): Promise<readonly PointMarineWeather[]> {
  const sample = pickSamplePoints(waypoints, 8);
  return Promise.all(sample.map(wp => fetchSinglePointWeather(wp, signal)));
}
