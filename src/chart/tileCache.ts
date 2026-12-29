/**
 * Free public chart tile sources + Slippy tile corridor calculator +
 * MapLibre GL custom `pelorus-tile://` protocol backed by IndexedDB.
 * Enables 1-click offline caching of Panama route corridors (Satellite + Ocean + OpenSeaMap).
 */

import maplibregl from "maplibre-gl";
import type { LatLon } from "../domain";
import { getTileBlob, putTileBlob } from "../storage/blobStore";

export type TileSourceId = "satellite" | "ocean" | "ocean-ref" | "coral-benthic" | "seamarks" | "osm";

export interface TileCoord {
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

const WEB_MERCATOR_HALF_WORLD = 20037508.342789244;

/**
 * Converts a Slippy map XYZ tile coordinate into an EPSG:3857 Web Mercator bounding box
 * [minX, minY, maxX, maxY] suitable for OGC WMS 1.1.1 GetMap requests.
 */
export function tileToWebMercatorBbox(z: number, x: number, y: number): readonly [number, number, number, number] {
  const n = 2 ** z;
  const tileSpan = (2 * WEB_MERCATOR_HALF_WORLD) / n;
  const minX = -WEB_MERCATOR_HALF_WORLD + x * tileSpan;
  const maxX = minX + tileSpan;
  const maxY = WEB_MERCATOR_HALF_WORLD - y * tileSpan;
  const minY = maxY - tileSpan;
  return [minX, minY, maxX, maxY];
}

export const TILE_SOURCES: Record<TileSourceId, {
  readonly label: string;
  readonly attribution: string;
  readonly maxZoom: number;
  readonly url: (z: number, x: number, y: number) => string;
}> = {
  satellite: {
    label: "Esri World Imagery (Satellite)",
    attribution: "Tiles © Esri, Maxar, Earthstar Geographics",
    maxZoom: 18,
    url: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
  },
  ocean: {
    label: "Esri Ocean Bathymetry",
    attribution: "Tiles © Esri, GEBCO, NOAA, National Geographic",
    maxZoom: 10,
    url: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/${z}/${y}/${x}`,
  },
  "ocean-ref": {
    label: "Esri Ocean Contours & Labels",
    attribution: "Tiles © Esri, GEBCO, NOAA",
    maxZoom: 10,
    url: (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Reference/MapServer/tile/${z}/${y}/${x}`,
  },
  "coral-benthic": {
    label: "Allen Coral Atlas Reef & Sand (5m)",
    attribution: "Benthic © Allen Coral Atlas (CC BY 4.0)",
    maxZoom: 16,
    url: (z, x, y) => {
      const [minX, minY, maxX, maxY] = tileToWebMercatorBbox(z, x, y);
      return `https://allencoralatlas.org/geoserver/ows?service=WMS&version=1.1.1&request=GetMap&layers=coral-atlas:benthic_data_verbose&styles=&srs=EPSG:3857&bbox=${minX.toFixed(3)},${minY.toFixed(3)},${maxX.toFixed(3)},${maxY.toFixed(3)}&width=256&height=256&format=image/png&transparent=true`;
    },
  },
  seamarks: {
    label: "OpenSeaMap Seamarks (Buoys & Lights)",
    attribution: "Seamarks © OpenSeaMap contributors",
    maxZoom: 18,
    url: (z, x, y) => `https://tiles.openseamap.org/seamark/${z}/${x}/${y}.png`,
  },
  osm: {
    label: "OpenStreetMap Coastal",
    attribution: "© OpenStreetMap contributors",
    maxZoom: 18,
    url: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
  },
};

export function lonLatToTile(lon: number, lat: number, zoom: number): TileCoord {
  const n = 2 ** zoom;
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const x = Math.max(0, Math.min(n - 1, Math.floor(((lon + 180) / 360) * n)));
  const y = Math.max(
    0,
    Math.min(n - 1, Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n)),
  );
  return { z: zoom, x, y };
}

/**
 * Computes deduplicated slippy tiles covering a route corridor (all segments buffered by `bufferNm`)
 * across zoom levels [minZoom..maxZoom].
 */
export function enumerateRouteCorridorTiles(
  points: readonly LatLon[],
  minZoom: number,
  maxZoom: number,
  bufferNm = 2.5,
  maxTiles = 900,
): readonly TileCoord[] {
  if (points.length === 0) return [];
  const degBufLat = bufferNm / 60;
  const avgLat = points.reduce((s, p) => s + p.lat, 0) / points.length;
  const degBufLon = degBufLat / Math.max(0.25, Math.cos((avgLat * Math.PI) / 180));

  const seen = new Set<string>();
  const out: TileCoord[] = [];

  // Sample points along each leg every ~1.5 NM so long diagonal legs don't leave gaps
  const samples: LatLon[] = [];
  for (let i = 0; i < points.length; i++) {
    samples.push(points[i]);
    if (i < points.length - 1) {
      const a = points[i];
      const b = points[i + 1];
      const approxNm = Math.hypot(b.lat - a.lat, (b.lon - a.lon) * Math.cos((avgLat * Math.PI) / 180)) * 60;
      const steps = Math.max(1, Math.min(60, Math.ceil(approxNm / Math.max(1, bufferNm * 0.7))));
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        samples.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t });
      }
    }
  }

  for (let z = minZoom; z <= maxZoom; z++) {
    for (const pt of samples) {
      const nw = lonLatToTile(pt.lon - degBufLon, pt.lat + degBufLat, z);
      const se = lonLatToTile(pt.lon + degBufLon, pt.lat - degBufLat, z);
      for (let x = nw.x; x <= se.x; x++) {
        for (let y = nw.y; y <= se.y; y++) {
          const key = `${z}/${x}/${y}`;
          if (!seen.has(key)) {
            seen.add(key);
            out.push({ z, x, y });
            if (out.length >= maxTiles) return out;
          }
        }
      }
    }
  }

  return out;
}

export function tileCacheKey(source: TileSourceId, z: number, x: number, y: number): string {
  return `${source}/${z}/${x}/${y}`;
}

// Transparent 1x1 PNG returned when an optional overlay tile (like OpenSeaMap) has no data / offline miss
const TRANSPARENT_1X1_PNG = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0,
  0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 96, 0, 0, 0, 2, 0, 1, 226, 33,
  188, 51, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

let protocolRegistered = false;

/**
 * Registers the `pelorus-tile://{source}/{z}/{x}/{y}` custom MapLibre protocol.
 * Checks IndexedDB cache first (instant offline rendering), otherwise fetches live
 * and caches tiles transparently for offline reuse.
 */
export function ensurePelorusTileProtocol(): void {
  if (protocolRegistered) return;
  if (typeof maplibregl.addProtocol !== "function") return;
  protocolRegistered = true;

  maplibregl.addProtocol("pelorus-tile", async (params, abortController) => {
    const raw = params.url.replace("pelorus-tile://", "");
    const parts = raw.split("/");
    if (parts.length !== 4) {
      throw new Error(`Malformed pelorus-tile URL: ${params.url}`);
    }
    const source = parts[0] as TileSourceId;
    const z = Number(parts[1]);
    const x = Number(parts[2]);
    const y = Number(parts[3]);
    const def = TILE_SOURCES[source];
    if (!def || !Number.isFinite(z) || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error(`Invalid tile coordinates: ${params.url}`);
    }

    const key = tileCacheKey(source, z, x, y);
    const cached = await getTileBlob(key);
    if (cached) {
      return { data: cached.bytes.buffer.slice(cached.bytes.byteOffset, cached.bytes.byteOffset + cached.bytes.byteLength) };
    }

    try {
      const response = await fetch(def.url(z, x, y), {
        signal: abortController.signal,
        mode: "cors",
      });
      if (!response.ok) {
        if (source === "seamarks" || source === "ocean-ref" || source === "coral-benthic") {
          return { data: TRANSPARENT_1X1_PNG.buffer.slice(0) };
        }
        throw new Error(`Tile HTTP ${response.status}`);
      }
      const buf = await response.arrayBuffer();
      const ct = response.headers.get("content-type") || "image/png";
      // Opportunistically persist viewed tiles into IndexedDB so any panned area works offline!
      void putTileBlob(key, new Uint8Array(buf.slice(0)), ct);
      return { data: buf };
    } catch (err) {
      if (source === "seamarks" || source === "ocean-ref" || source === "coral-benthic") {
        return { data: TRANSPARENT_1X1_PNG.buffer.slice(0) };
      }
      throw err;
    }
  });
}

export interface CorridorDownloadProgress {
  readonly completed: number;
  readonly total: number;
  readonly cachedHits: number;
  readonly failed: number;
  readonly bytesDownloaded: number;
}

/**
 * Prefetches all tiles for the requested sources along a route corridor into IndexedDB.
 */
export async function downloadCorridorTiles(params: {
  points: readonly LatLon[];
  sources: readonly TileSourceId[];
  minZoom: number;
  maxZoom: number;
  bufferNm: number;
  signal?: AbortSignal;
  onProgress?: (progress: CorridorDownloadProgress) => void;
}): Promise<CorridorDownloadProgress> {
  const jobs: Array<{ source: TileSourceId; coord: TileCoord }> = [];
  for (const source of params.sources) {
    const cappedMax = Math.min(params.maxZoom, TILE_SOURCES[source].maxZoom);
    if (cappedMax < params.minZoom) continue;
    const coords = enumerateRouteCorridorTiles(params.points, params.minZoom, cappedMax, params.bufferNm, 450);
    for (const coord of coords) {
      jobs.push({ source, coord });
    }
  }

  let completed = 0;
  let cachedHits = 0;
  let failed = 0;
  let bytesDownloaded = 0;
  const total = jobs.length;

  const report = () => {
    params.onProgress?.({ completed, total, cachedHits, failed, bytesDownloaded });
  };
  report();

  const concurrency = 6;
  let cursor = 0;

  async function worker() {
    while (cursor < jobs.length) {
      if (params.signal?.aborted) return;
      const job = jobs[cursor++];
      const key = tileCacheKey(job.source, job.coord.z, job.coord.x, job.coord.y);
      const existing = await getTileBlob(key);
      if (existing) {
        cachedHits += 1;
        completed += 1;
        report();
        continue;
      }
      try {
        const res = await fetch(TILE_SOURCES[job.source].url(job.coord.z, job.coord.x, job.coord.y), {
          signal: params.signal,
          mode: "cors",
        });
        if (res.ok) {
          const buf = await res.arrayBuffer();
          bytesDownloaded += buf.byteLength;
          await putTileBlob(key, new Uint8Array(buf), res.headers.get("content-type") || "image/png");
        } else {
          failed += 1;
        }
      } catch {
        failed += 1;
      }
      completed += 1;
      report();
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, jobs.length)) }, () => worker()));
  return { completed, total, cachedHits, failed, bytesDownloaded };
}
