import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { ProposeRouteAction } from "../ai/protocol";
import { scanAreaMarineSpots } from "../chart/discover";
import { PANAMA_DEFAULT_VIEW, type PanamaSpot } from "../chart/panama";
import { resolveSpotProvenance, type SpotFieldReview } from "../chart/provenance";
import type { ChartDisplaySettings, HazardPin, RouteWaypoint } from "../chart/source";
import { ensurePelorusTileProtocol, TILE_SOURCES } from "../chart/tileCache";
import {
  fetchViewportMarineGrid,
  formatCompassCardinal,
  type MarineConditionsSnapshot,
  type MarineGridResult,
} from "../chart/weather";
import {
  computeRouteSummary,
  estimateMagneticDeclinationDeg,
  FEET_PER_METER,
  formatBearing,
  formatCoordDdm,
  haversineDistanceNm,
  initialBearingDeg,
  midpointLatLon,
  trueToMagneticDeg,
  type LatLon,
} from "../domain";

export type ChartToolMode = "plot" | "spot" | "hazard" | "pan" | "measure";

export interface FlyToRequest {
  readonly id: number;
  readonly center: readonly [number, number];
  readonly zoom: number;
}

export interface ChartViewportProps {
  readonly waypoints: readonly RouteWaypoint[];
  readonly hazards: readonly HazardPin[];
  readonly allSpots: readonly PanamaSpot[];
  readonly spotReviews: Readonly<Record<string, SpotFieldReview>>;
  readonly display: ChartDisplaySettings;
  readonly cruiseKnots: number;
  readonly fuelLph: number;
  readonly tool: ChartToolMode;
  readonly selectedWaypointId: string | null;
  readonly flyTo: FlyToRequest | null;
  readonly fitTrigger: number;
  readonly scanTrigger: number;
  readonly previewProposal: ProposeRouteAction | null;
  readonly onCommitPreviewProposal: () => void;
  readonly onDismissPreviewProposal: () => void;
  readonly onToolChange: (tool: ChartToolMode) => void;
  readonly onToggleDisplay: (patch: Partial<ChartDisplaySettings>, label: string) => void;
  readonly onAddWaypoint: (lat: number, lon: number, name?: string, kind?: RouteWaypoint["kind"], notes?: string) => void;
  readonly onSetStartWaypoint: (lat: number, lon: number, name: string, kind: RouteWaypoint["kind"], notes?: string) => void;
  readonly onMoveWaypoint: (id: string, lat: number, lon: number) => void;
  readonly onInsertWaypoint: (afterIndex: number, lat: number, lon: number) => void;
  readonly onSelectWaypoint: (id: string | null) => void;
  readonly onAddHazard: (lat: number, lon: number) => void;
  readonly onDeleteHazard: (id: string) => void;
  readonly onPickSpotCoord: (lat: number, lon: number) => void;
  readonly onSaveDiscoveredSpot: (spot: PanamaSpot) => void;
  readonly onDeleteCustomSpot: (id: string) => void;
  readonly onSetSpotReview: (spotId: string, status: "verified" | "flagged", note?: string) => void;
  readonly onClearSpotReview: (spotId: string) => void;
  readonly onDiscoveredSpots: (spots: readonly PanamaSpot[], statusText: string) => void;
  readonly onDropFiles: (files: FileList) => void;
}

function buildInitialStyle(display: ChartDisplaySettings): maplibregl.StyleSpecification {
  const showSat = display.baseLayer === "satellite";
  const showOcean = display.baseLayer === "ocean" || display.baseLayer === "satellite";
  const showOsm = display.baseLayer === "osm";
  const satOpacity = showSat ? display.satelliteBlend : 0;

  return {
    version: 8,
    sources: {
      ocean: {
        type: "raster",
        tiles: ["pelorus-tile://ocean/{z}/{x}/{y}"],
        tileSize: 256,
        maxzoom: TILE_SOURCES.ocean.maxZoom,
        attribution: TILE_SOURCES.ocean.attribution,
      },
      satellite: {
        type: "raster",
        tiles: ["pelorus-tile://satellite/{z}/{x}/{y}"],
        tileSize: 256,
        maxzoom: TILE_SOURCES.satellite.maxZoom,
        attribution: TILE_SOURCES.satellite.attribution,
      },
      osm: {
        type: "raster",
        tiles: ["pelorus-tile://osm/{z}/{x}/{y}"],
        tileSize: 256,
        maxzoom: TILE_SOURCES.osm.maxZoom,
        attribution: TILE_SOURCES.osm.attribution,
      },
      "ocean-ref": {
        type: "raster",
        tiles: ["pelorus-tile://ocean-ref/{z}/{x}/{y}"],
        tileSize: 256,
        maxzoom: TILE_SOURCES["ocean-ref"].maxZoom,
      },
      "coral-benthic": {
        type: "raster",
        tiles: ["pelorus-tile://coral-benthic/{z}/{x}/{y}"],
        tileSize: 256,
        maxzoom: TILE_SOURCES["coral-benthic"].maxZoom,
        attribution: TILE_SOURCES["coral-benthic"].attribution,
      },
      seamarks: {
        type: "raster",
        tiles: ["pelorus-tile://seamarks/{z}/{x}/{y}"],
        tileSize: 256,
        maxzoom: TILE_SOURCES.seamarks.maxZoom,
        attribution: TILE_SOURCES.seamarks.attribution,
      },
      "route-line": {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      },
      "measure-line": {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      },
      "ai-preview-line": {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      },
    },
    layers: [
      { id: "bg", type: "background", paint: { "background-color": "#060b11" } },
      {
        id: "layer-ocean",
        type: "raster",
        source: "ocean",
        layout: { visibility: showOcean ? "visible" : "none" },
        paint: { "raster-opacity": 1 },
      },
      {
        id: "layer-satellite",
        type: "raster",
        source: "satellite",
        layout: { visibility: showSat ? "visible" : "none" },
        paint: { "raster-opacity": satOpacity },
      },
      {
        id: "layer-osm",
        type: "raster",
        source: "osm",
        layout: { visibility: showOsm ? "visible" : "none" },
        paint: { "raster-opacity": 1 },
      },
      {
        id: "layer-coral-benthic",
        type: "raster",
        source: "coral-benthic",
        layout: { visibility: display.showCoralBenthic ? "visible" : "none" },
        paint: { "raster-opacity": 0.68 },
      },
      {
        id: "layer-ocean-ref",
        type: "raster",
        source: "ocean-ref",
        layout: { visibility: display.showOceanContours ? "visible" : "none" },
        paint: { "raster-opacity": showSat ? 0.78 : 0.95 },
      },
      {
        id: "layer-seamarks",
        type: "raster",
        source: "seamarks",
        layout: { visibility: display.showSeamarks ? "visible" : "none" },
        paint: { "raster-opacity": 1 },
      },
      {
        id: "route-casing",
        type: "line",
        source: "route-line",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#060b11", "line-width": 6, "line-opacity": 0.85 },
      },
      {
        id: "route-stroke",
        type: "line",
        source: "route-line",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#59d8ff", "line-width": 3, "line-opacity": 0.98 },
      },
      {
        id: "measure-stroke",
        type: "line",
        source: "measure-line",
        layout: { "line-cap": "round" },
        paint: { "line-color": "#fbbf24", "line-width": 2.5, "line-dasharray": [4, 3] },
      },
      {
        id: "ai-preview-casing",
        type: "line",
        source: "ai-preview-line",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#060b11", "line-width": 7, "line-opacity": 0.85 },
      },
      {
        id: "ai-preview-stroke",
        type: "line",
        source: "ai-preview-line",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#fbbf24", "line-width": 3.5, "line-dasharray": [3, 2] },
      },
    ],
  };
}

function windColor(knots: number | null): string {
  if (knots === null) return "#93a9bf";
  if (knots >= 24) return "#f87171";
  if (knots >= 17) return "#fbbf24";
  if (knots >= 11) return "#59d8ff";
  return "#34d399";
}

function swellColor(meters: number | null): string {
  if (meters === null) return "#60a5fa";
  if (meters >= 2.2) return "#f87171";
  if (meters >= 1.3) return "#fbbf24";
  return "#38bdf8";
}

function formatHourBadge(timeIso: string | undefined, offsetHr: number): string {
  if (!timeIso) return offsetHr === 0 ? "NOW" : `+${offsetHr}h`;
  const d = new Date(timeIso);
  if (Number.isNaN(d.getTime())) return offsetHr === 0 ? "NOW" : `+${offsetHr}h`;
  const day = d.toLocaleDateString("en-US", { weekday: "short" });
  const hh = String(d.getHours()).padStart(2, "0");
  return offsetHr === 0 ? `NOW · ${day} ${hh}:00` : `+${offsetHr}h · ${day} ${hh}:00`;
}

function createVectorArrowSvg(rotationDeg: number, color: string, kind: "wind" | "current" | "swell"): string {
  if (kind === "current") {
    // Double chevron flowing in current SET direction (towards)
    return `<svg width="20" height="20" viewBox="0 0 24 24" style="transform:rotate(${rotationDeg}deg);display:block"><path d="M12 2 L17 9 L14 9 L14 14 L17 14 L12 21 L7 14 L10 14 L10 9 L7 9 Z" fill="none"/><path d="M12 3 L18 11 L14.8 11 L12 7.2 L9.2 11 L6 11 Z M12 10 L18 18 L14.8 18 L12 14.2 L9.2 18 L6 18 Z" fill="${color}" stroke="#060b11" stroke-width="0.9"/></svg>`;
  }
  if (kind === "swell") {
    // Broad swell wave arrow propagating in swell travel direction
    return `<svg width="19" height="19" viewBox="0 0 24 24" style="transform:rotate(${rotationDeg}deg);display:block"><path d="M12 3 L19 13 L14.5 13 L14.5 20 L9.5 20 L9.5 13 L5 13 Z" fill="${color}" fill-opacity="0.9" stroke="#060b11" stroke-width="1.2"/></svg>`;
  }
  // Wind dart arrow pointing downwind
  return `<svg width="18" height="18" viewBox="0 0 24 24" style="transform:rotate(${rotationDeg}deg);display:block"><path d="M12 2 L18 20 L12 15.5 L6 20 Z" fill="${color}" stroke="#060b11" stroke-width="1.2"/></svg>`;
}

export default function ChartViewport(props: ChartViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const wpMarkersRef = useRef<maplibregl.Marker[]>([]);
  const midMarkersRef = useRef<maplibregl.Marker[]>([]);
  const labelMarkersRef = useRef<maplibregl.Marker[]>([]);
  const hazardMarkersRef = useRef<maplibregl.Marker[]>([]);
  const anchorageMarkersRef = useRef<maplibregl.Marker[]>([]);
  const marineMarkersRef = useRef<maplibregl.Marker[]>([]);
  const previewMarkersRef = useRef<maplibregl.Marker[]>([]);
  const gpsMarkerRef = useRef<maplibregl.Marker | null>(null);
  const marineAbortRef = useRef<AbortController | null>(null);
  const userMovedCameraRef = useRef(false);

  const [cursorCoord, setCursorCoord] = useState<LatLon | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(PANAMA_DEFAULT_VIEW.zoom);
  const [dropActive, setDropActive] = useState(false);
  const [measurePts, setMeasurePts] = useState<readonly LatLon[]>([]);
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const [mapLoaded, setMapLoaded] = useState(false);

  // Live Open-Meteo Wind + Ocean Current + Swell grid state
  const [marineGrid, setMarineGrid] = useState<MarineGridResult | null>(null);
  const [marineLoading, setMarineLoading] = useState(false);
  const [marineError, setMarineError] = useState<string | null>(null);
  const [forecastHour, setForecastHour] = useState(0);
  const [scanLoading, setScanLoading] = useState(false);

  const propsRef = useRef(props);
  propsRef.current = props;

  const anyMarineOverlay =
    props.display.showWindOverlay || props.display.showCurrentOverlay || props.display.showSwellOverlay;

  const routeSummary = useMemo(
    () => computeRouteSummary(props.waypoints, props.cruiseKnots, props.fuelLph),
    [props.waypoints, props.cruiseKnots, props.fuelLph],
  );

  const sampleMarineViewport = useCallback(async () => {
    const map = mapRef.current;
    if (!map) return;
    marineAbortRef.current?.abort();
    const ctrl = new AbortController();
    marineAbortRef.current = ctrl;
    setMarineLoading(true);
    setMarineError(null);
    try {
      const b = map.getBounds();
      const res = await fetchViewportMarineGrid(
        { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() },
        5,
        4,
        ctrl.signal,
      );
      if (!ctrl.signal.aborted) {
        setMarineGrid(res);
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        setMarineError(err instanceof Error ? err.message : "Failed loading live marine data");
      }
    } finally {
      if (!ctrl.signal.aborted) setMarineLoading(false);
    }
  }, []);

  // Initialize MapLibre WebGL viewport once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    ensurePelorusTileProtocol();

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: el,
        style: buildInitialStyle(propsRef.current.display),
        center: [PANAMA_DEFAULT_VIEW.center[0], PANAMA_DEFAULT_VIEW.center[1]],
        zoom: PANAMA_DEFAULT_VIEW.zoom,
        minZoom: 3,
        maxZoom: 18,
        attributionControl: false,
      });
    } catch (err) {
      setMapError(err instanceof Error ? err.message : "WebGL chart viewport unavailable");
      return;
    }

    mapRef.current = map;
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 130, unit: "nautical" }), "bottom-right");
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

    map.on("load", () => {
      const src = map.getSource("route-line") as maplibregl.GeoJSONSource | undefined;
      if (src) {
        const wps = propsRef.current.waypoints;
        src.setData({
          type: "FeatureCollection",
          features:
            wps.length >= 2
              ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: wps.map(w => [w.lon, w.lat]) } }]
              : [],
        });
      }
      const wps = propsRef.current.waypoints;
      if (!userMovedCameraRef.current && wps.length >= 2) {
        const bounds = new maplibregl.LngLatBounds();
        wps.forEach(w => bounds.extend([w.lon, w.lat]));
        map.fitBounds(bounds, { padding: 80, maxZoom: 12.5, duration: 0 });
      }
      setMapLoaded(true);
    });

    map.on("mousemove", ev => {
      setCursorCoord({ lat: ev.lngLat.lat, lon: ev.lngLat.lng });
    });

    map.on("zoom", () => {
      setZoomLevel(map.getZoom());
    });

    map.on("click", ev => {
      const p = propsRef.current;
      const lat = Number(ev.lngLat.lat.toFixed(6));
      const lon = Number(ev.lngLat.lng.toFixed(6));
      if (p.tool === "plot") {
        p.onAddWaypoint(lat, lon);
      } else if (p.tool === "spot") {
        p.onPickSpotCoord(lat, lon);
      } else if (p.tool === "hazard") {
        p.onAddHazard(lat, lon);
      } else if (p.tool === "measure") {
        setMeasurePts(prev => (prev.length >= 2 ? [{ lat, lon }] : [...prev, { lat, lon }]));
      }
    });

    return () => {
      marineAbortRef.current?.abort();
      map.remove();
      mapRef.current = null;
      setMapLoaded(false);
    };
  }, []);

  // Auto-sample live Wind/Current/Swell grid when map loads or overlays turn on
  useEffect(() => {
    if (!mapLoaded || !anyMarineOverlay) return;
    if (!marineGrid) {
      void sampleMarineViewport();
    }
  }, [mapLoaded, anyMarineOverlay, marineGrid, sampleMarineViewport]);

  // Update cursor style based on active tool
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const canvas = map.getCanvas();
    if (props.tool === "plot" || props.tool === "spot" || props.tool === "hazard" || props.tool === "measure") {
      canvas.style.cursor = "crosshair";
    } else {
      canvas.style.cursor = "";
    }
    if (props.tool !== "measure") {
      setMeasurePts([]);
    }
  }, [props.tool]);

  // Sync display layers smoothly with zero map rebuild
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;

    const showSat = props.display.baseLayer === "satellite";
    const showOcean = props.display.baseLayer === "ocean" || props.display.baseLayer === "satellite";
    const showOsm = props.display.baseLayer === "osm";

    const setVis = (id: string, visible: boolean) => {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", visible ? "visible" : "none");
    };
    setVis("layer-ocean", showOcean);
    setVis("layer-satellite", showSat);
    setVis("layer-osm", showOsm);
    setVis("layer-coral-benthic", props.display.showCoralBenthic);
    setVis("layer-ocean-ref", props.display.showOceanContours);
    setVis("layer-seamarks", props.display.showSeamarks);

    if (map.getLayer("layer-satellite")) {
      map.setPaintProperty("layer-satellite", "raster-opacity", showSat ? props.display.satelliteBlend : 0);
    }
    if (map.getLayer("layer-ocean-ref")) {
      map.setPaintProperty("layer-ocean-ref", "raster-opacity", showSat ? 0.78 : 0.95);
    }
  }, [props.display]);

  // Render live on-chart Wind, Ocean Current & Swell vector overlays
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    marineMarkersRef.current.forEach(m => m.remove());
    marineMarkersRef.current = [];
    if (!marineGrid || !anyMarineOverlay) return;

    const showWind = props.display.showWindOverlay;
    const showCurrent = props.display.showCurrentOverlay;
    const showSwell = props.display.showSwellOverlay;

    for (const node of marineGrid.nodes) {
      const snap: MarineConditionsSnapshot =
        forecastHour === 0 ? node.current : (node.hourly[forecastHour] ?? node.current);

      const el = document.createElement("div");
      el.className = "marine-vector-node";
      el.title = "Click for live Wind, Ocean Current, Swell & Tide";

      const parts: string[] = [];
      if (showWind && snap.windKnots !== null && snap.windFromDeg !== null) {
        // Meteorological FROM -> arrow points DOWNWIND (+180°)
        const rot = (snap.windFromDeg + 180) % 360;
        const col = windColor(snap.windKnots);
        parts.push(
          `<div class="mv-chip mv-wind" style="--mv-color:${col}">${createVectorArrowSvg(rot, col, "wind")}<span>${Math.round(snap.windKnots)}k</span></div>`,
        );
      }
      if (showCurrent && snap.currentKnots !== null && snap.currentToDeg !== null) {
        // Oceanographic TOWARDS (SET) -> arrow points directly in currentToDeg
        const col = "#d946ef";
        parts.push(
          `<div class="mv-chip mv-current" style="--mv-color:${col}">${createVectorArrowSvg(snap.currentToDeg, col, "current")}<span>${snap.currentKnots.toFixed(1)}k</span></div>`,
        );
      }
      if (showSwell && (snap.swellHeightM ?? snap.waveHeightM) !== null) {
        const h = snap.swellHeightM ?? snap.waveHeightM ?? 0;
        const p = snap.swellPeriodS ?? snap.wavePeriodS;
        const fromDeg = snap.swellFromDeg ?? snap.waveFromDeg ?? 0;
        // Swell arrives FROM -> wave travel direction (+180°)
        const rot = (fromDeg + 180) % 360;
        const col = swellColor(h);
        parts.push(
          `<div class="mv-chip mv-swell" style="--mv-color:${col}">${createVectorArrowSvg(rot, col, "swell")}<span>${h.toFixed(1)}m${p !== null ? `·${Math.round(p)}s` : ""}</span></div>`,
        );
      }

      if (parts.length === 0) continue;
      el.innerHTML = parts.join("");

      const popupNode = document.createElement("div");
      popupNode.className = "chart-popup marine-popup";
      const header = document.createElement("strong");
      header.textContent = `Live Marine · ${formatHourBadge(snap.timeIso, forecastHour)}`;
      const coord = document.createElement("div");
      coord.className = "popup-meta";
      coord.textContent = formatCoordDdm({ lat: node.lat, lon: node.lon });

      const rows = document.createElement("div");
      rows.className = "marine-popup-rows";
      const addRow = (label: string, value: string, accentClass = "") => {
        const r = document.createElement("div");
        r.className = `mp-row ${accentClass}`;
        const l = document.createElement("span");
        l.textContent = label;
        const v = document.createElement("b");
        v.textContent = value;
        r.append(l, v);
        rows.appendChild(r);
      };

      addRow(
        "Wind",
        snap.windKnots !== null
          ? `${snap.windKnots.toFixed(1)} kn${snap.windGustKnots !== null ? ` (G${snap.windGustKnots.toFixed(0)})` : ""} from ${formatCompassCardinal(snap.windFromDeg)} ${snap.windFromDeg !== null ? formatBearing(snap.windFromDeg) : ""}`
          : "—",
        "mp-wind",
      );
      addRow(
        "Current (Set)",
        snap.currentKnots !== null
          ? `${snap.currentKnots.toFixed(2)} kn → ${formatCompassCardinal(snap.currentToDeg)} ${snap.currentToDeg !== null ? formatBearing(snap.currentToDeg) : ""}`
          : "—",
        "mp-current",
      );
      addRow(
        "Primary Swell",
        snap.swellHeightM !== null
          ? `${snap.swellHeightM.toFixed(2)}m (${(snap.swellHeightM * FEET_PER_METER).toFixed(1)}ft) @ ${snap.swellPeriodS?.toFixed(1) ?? "—"}s from ${formatCompassCardinal(snap.swellFromDeg)}`
          : "—",
        "mp-swell",
      );
      if (snap.windWaveHeightM !== null) {
        addRow(
          "Wind Chop",
          `${snap.windWaveHeightM.toFixed(2)}m @ ${snap.windWavePeriodS?.toFixed(1) ?? "—"}s`,
        );
      }
      if (snap.seaLevelMsl !== null) {
        addRow("Sea Level / Tide", `${snap.seaLevelMsl >= 0 ? "+" : ""}${snap.seaLevelMsl.toFixed(2)}m MSL`);
      }
      if (snap.waterTempC !== null) {
        const f = (snap.waterTempC * 9) / 5 + 32;
        addRow("Water Temp", `${snap.waterTempC.toFixed(1)}°C / ${f.toFixed(0)}°F`);
      }

      popupNode.append(header, coord, rows);

      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([node.lon, node.lat])
        .setPopup(new maplibregl.Popup({ offset: 14, closeButton: true }).setDOMContent(popupNode))
        .addTo(map);
      marineMarkersRef.current.push(marker);
    }
  }, [
    marineGrid,
    forecastHour,
    anyMarineOverlay,
    props.display.showWindOverlay,
    props.display.showCurrentOverlay,
    props.display.showSwellOverlay,
  ]);

  // Update route GeoJSON polyline + draggable waypoint markers + midpoint insert handles + leg labels
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const updateRouteLine = (coords: [number, number][]) => {
      if (!map.isStyleLoaded()) return;
      const src = map.getSource("route-line") as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      src.setData({
        type: "FeatureCollection",
        features:
          coords.length >= 2
            ? [{ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: coords } }]
            : [],
      });
    };

    const liveCoords: [number, number][] = props.waypoints.map(w => [w.lon, w.lat]);
    updateRouteLine(liveCoords);

    wpMarkersRef.current.forEach(m => m.remove());
    wpMarkersRef.current = [];
    midMarkersRef.current.forEach(m => m.remove());
    midMarkersRef.current = [];
    labelMarkersRef.current.forEach(m => m.remove());
    labelMarkersRef.current = [];

    props.waypoints.forEach((wp, idx) => {
      const el = document.createElement("div");
      const roleClass =
        idx === 0
          ? "wp-marker start"
          : idx === props.waypoints.length - 1
            ? "wp-marker end"
            : "wp-marker mid";
      el.className = `${roleClass}${props.selectedWaypointId === wp.id ? " selected" : ""}`;
      el.textContent = String(idx + 1);
      el.title = `${idx + 1}. ${wp.name} (drag to adjust)`;
      el.addEventListener("click", ev => {
        ev.stopPropagation();
        propsRef.current.onSelectWaypoint(wp.id);
      });

      const marker = new maplibregl.Marker({ element: el, draggable: true })
        .setLngLat([wp.lon, wp.lat])
        .addTo(map);

      marker.on("drag", () => {
        const ll = marker.getLngLat();
        liveCoords[idx] = [ll.lng, ll.lat];
        updateRouteLine(liveCoords);
      });

      marker.on("dragend", () => {
        const ll = marker.getLngLat();
        propsRef.current.onMoveWaypoint(wp.id, Number(ll.lat.toFixed(6)), Number(ll.lng.toFixed(6)));
      });

      wpMarkersRef.current.push(marker);
    });

    routeSummary.legs.forEach((leg, idx) => {
      const a = props.waypoints[idx];
      const b = props.waypoints[idx + 1];
      if (!a || !b) return;
      const mid = midpointLatLon(a, b);

      const plusEl = document.createElement("button");
      plusEl.type = "button";
      plusEl.className = "leg-mid-handle";
      plusEl.textContent = "+";
      plusEl.title = `Insert waypoint on leg ${idx + 1} (${leg.distanceNm.toFixed(1)} NM)`;
      plusEl.addEventListener("click", ev => {
        ev.stopPropagation();
        propsRef.current.onInsertWaypoint(idx, mid.lat, mid.lon);
      });
      const plusMarker = new maplibregl.Marker({ element: plusEl })
        .setLngLat([mid.lon, mid.lat])
        .addTo(map);
      midMarkersRef.current.push(plusMarker);

      if (props.display.showLegLabels && leg.distanceNm >= 0.15) {
        const lbl = document.createElement("div");
        lbl.className = "leg-label-pill";
        const brg =
          props.display.bearingMode === "magnetic"
            ? `${formatBearing(leg.bearingMagDeg)}M`
            : `${formatBearing(leg.bearingTrueDeg)}T`;
        lbl.textContent = `${leg.distanceNm.toFixed(1)} NM · ${brg}`;
        const lblMarker = new maplibregl.Marker({ element: lbl, offset: [0, -20] })
          .setLngLat([mid.lon, mid.lat])
          .addTo(map);
        labelMarkersRef.current.push(lblMarker);
      }
    });
  }, [props.waypoints, props.selectedWaypointId, props.display.showLegLabels, props.display.bearingMode, routeSummary]);

  // Hazard pins
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    hazardMarkersRef.current.forEach(m => m.remove());
    hazardMarkersRef.current = [];

    for (const hz of props.hazards) {
      const el = document.createElement("div");
      el.className = `hazard-marker sev-${hz.severity}`;
      el.textContent = "!";
      el.title = `${hz.label}${hz.notes ? ` — ${hz.notes}` : ""}`;

      const popupNode = document.createElement("div");
      popupNode.className = "chart-popup";
      const title = document.createElement("strong");
      title.textContent = hz.label;
      popupNode.appendChild(title);
      if (hz.notes) {
        const p = document.createElement("p");
        p.textContent = hz.notes;
        popupNode.appendChild(p);
      }
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "popup-btn danger";
      delBtn.textContent = "Remove Hazard Pin";
      delBtn.onclick = () => propsRef.current.onDeleteHazard(hz.id);
      popupNode.appendChild(delBtn);

      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([hz.lon, hz.lat])
        .setPopup(new maplibregl.Popup({ offset: 14, closeButton: true }).setDOMContent(popupNode))
        .addTo(map);
      hazardMarkersRef.current.push(marker);
    }
  }, [props.hazards]);

  // Live OSM / OpenSeaMap Overpass Area Scanner triggered by toolbar or sidebar button
  const runOverpassScan = useCallback(async () => {
    const map = mapRef.current;
    if (!map) return;
    setScanLoading(true);
    try {
      const b = map.getBounds();
      const discovered = await scanAreaMarineSpots(
        { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() },
        propsRef.current.allSpots.filter(s => s.source !== "osm" && s.source !== "benthic"),
      );
      const ramps = discovered.filter(s => s.category === "launch").length;
      const sandPockets = discovered.filter(s => s.source === "benthic").length;
      const osmAnchors = discovered.filter(s => s.category === "anchorage" && s.source === "osm").length;
      const marinas = discovered.filter(s => s.category === "marina").length;
      propsRef.current.onDiscoveredSpots(
        discovered,
        discovered.length > 0
          ? `Area scan found ${discovered.length} spots (${sandPockets} Coral Atlas sand pockets, ${osmAnchors} OSM anchorages, ${ramps} ramps, ${marinas} marinas)`
          : "No additional OSM or Coral Atlas sand pockets found in this view — zoom in on a reef/coast or drop a custom spot (+ Spot)",
      );
    } catch (err) {
      propsRef.current.onDiscoveredSpots(
        [],
        `Overpass scan failed: ${err instanceof Error ? err.message : "network error"}`,
      );
    } finally {
      setScanLoading(false);
    }
  }, []);

  useEffect(() => {
    if (props.scanTrigger > 0) {
      void runOverpassScan();
    }
  }, [props.scanTrigger, runOverpassScan]);

  // Curated + User-Saved + Live OSM boat launches, marinas & anchorages layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    anchorageMarkersRef.current.forEach(m => m.remove());
    anchorageMarkersRef.current = [];

    const visibleSpots = props.allSpots.filter(spot =>
      spot.category === "launch" ? props.display.showLaunches : props.display.showAnchorages,
    );

    const buildSpotNote = (spot: PanamaSpot) => {
      const parts = [spot.depthHint];
      if (spot.launchSurface) parts.push(spot.launchSurface.replace("-", " "));
      if (spot.tideWindow) parts.push(spot.tideWindow.replace(/-/g, " "));
      if (spot.holding) parts.push(`holding: ${spot.holding}`);
      return `${parts.join(" · ")} — ${spot.notes}`;
    };

    const createSpotPopupNode = (spot: PanamaSpot) => {
      const prov = resolveSpotProvenance(spot, propsRef.current.spotReviews[spot.id]);
      const popupNode = document.createElement("div");
      popupNode.className = "chart-popup";

      const badgeRow = document.createElement("div");
      badgeRow.className = "popup-badge-row";

      const badge = document.createElement("span");
      badge.className = `spot-cat-badge cat-${spot.category}`;
      badge.textContent =
        spot.category === "launch"
          ? `LAUNCH · ${(spot.launchSurface ?? "ramp").replace("-", " ").toUpperCase()}`
          : spot.category === "marina"
            ? "MARINA"
            : "ANCHORAGE";

      const trustBadge = document.createElement("span");
      trustBadge.className = `trust-pill trust-${prov.level}`;
      trustBadge.textContent = prov.shortLabel;
      trustBadge.title = prov.summary;

      badgeRow.append(badge, trustBadge);

      const title = document.createElement("strong");
      title.textContent = spot.name;
      const meta = document.createElement("div");
      meta.className = "popup-meta";
      meta.textContent = `${spot.region} (${spot.coast}) · ${spot.depthHint}`;

      const provSummary = document.createElement("div");
      provSummary.className = `popup-prov-summary trust-${prov.level}`;
      provSummary.textContent = prov.summary;

      popupNode.append(badgeRow, title, meta, provSummary);

      if (spot.tideWindow || spot.vehicleNote) {
        const launchInfo = document.createElement("div");
        launchInfo.className = "popup-detail";
        launchInfo.textContent = [
          spot.tideWindow ? `Tide: ${spot.tideWindow.replace(/-/g, " ")}` : "",
          spot.vehicleNote ?? "",
        ]
          .filter(Boolean)
          .join(" · ");
        popupNode.appendChild(launchInfo);
      }
      if (spot.holding || spot.protection) {
        const ancInfo = document.createElement("div");
        ancInfo.className = "popup-detail";
        ancInfo.textContent = [
          spot.holding ? `Holding: ${spot.holding}` : "",
          spot.protection ?? "",
        ]
          .filter(Boolean)
          .join(" · ");
        popupNode.appendChild(ancInfo);
      }

      const p = document.createElement("p");
      p.textContent = spot.notes;
      popupNode.appendChild(p);

      // Direct provenance source pills/links
      if (prov.sources.length > 0) {
        const srcRow = document.createElement("div");
        srcRow.className = "spot-sources-row";
        for (const src of prov.sources) {
          if (src.url) {
            const a = document.createElement("a");
            a.href = src.url;
            a.target = "_blank";
            a.rel = "noopener noreferrer";
            a.className = `source-chip src-kind-${src.kind}`;
            a.textContent = `${src.label} ↗`;
            if (src.detail) a.title = src.detail;
            srcRow.appendChild(a);
          } else {
            const span = document.createElement("span");
            span.className = `source-chip src-kind-${src.kind}`;
            span.textContent = src.label;
            if (src.detail) span.title = src.detail;
            srcRow.appendChild(span);
          }
        }
        popupNode.appendChild(srcRow);
      }

      // Universal coordinate verification links
      const verifyRow = document.createElement("div");
      verifyRow.className = "spot-verify-links";
      const lbl = document.createElement("span");
      lbl.className = "verify-links-label";
      lbl.textContent = "Verify:";
      verifyRow.appendChild(lbl);
      for (const link of prov.verifyLinks) {
        const a = document.createElement("a");
        a.href = link.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = `${link.label} ↗`;
        a.title = link.title;
        verifyRow.appendChild(a);
      }
      popupNode.appendChild(verifyRow);

      const actions = document.createElement("div");
      actions.className = "popup-actions";

      const startBtn = document.createElement("button");
      startBtn.type = "button";
      startBtn.className = "popup-btn start";
      startBtn.textContent = "Set Launch / Start";
      startBtn.onclick = () =>
        propsRef.current.onSetStartWaypoint(spot.lat, spot.lon, spot.name, spot.category, buildSpotNote(spot));

      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "popup-btn";
      addBtn.textContent = "+ Add Stop";
      addBtn.onclick = () =>
        propsRef.current.onAddWaypoint(spot.lat, spot.lon, spot.name, spot.category, buildSpotNote(spot));

      actions.append(startBtn, addBtn);
      popupNode.appendChild(actions);

      // Field logbook quick verification / flagging controls
      const logRow = document.createElement("div");
      logRow.className = "popup-actions";
      const verifyBtn = document.createElement("button");
      verifyBtn.type = "button";
      verifyBtn.className = "popup-btn secondary";
      verifyBtn.textContent = prov.fieldReview?.status === "verified" ? "✓ Verified (Reset)" : "✓ Field-Verify";
      verifyBtn.onclick = () => {
        if (prov.fieldReview?.status === "verified") {
          propsRef.current.onClearSpotReview(spot.id);
        } else {
          propsRef.current.onSetSpotReview(spot.id, "verified");
        }
      };

      const flagBtn = document.createElement("button");
      flagBtn.type = "button";
      flagBtn.className = "popup-btn danger";
      flagBtn.textContent = prov.fieldReview?.status === "flagged" ? "⚠ Flagged (Reset)" : "⚠ Flag Issue";
      flagBtn.onclick = () => {
        if (prov.fieldReview?.status === "flagged") {
          propsRef.current.onClearSpotReview(spot.id);
        } else {
          propsRef.current.onSetSpotReview(spot.id, "flagged");
        }
      };
      logRow.append(verifyBtn, flagBtn);
      popupNode.appendChild(logRow);

      if (spot.source === "osm" || spot.source === "benthic") {
        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "popup-btn secondary";
        saveBtn.textContent = "★ Save to My Spots";
        saveBtn.onclick = () => propsRef.current.onSaveDiscoveredSpot(spot);
        popupNode.appendChild(saveBtn);
      } else if (spot.source === "user") {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "popup-btn danger";
        delBtn.textContent = "Delete Saved Spot";
        delBtn.onclick = () => propsRef.current.onDeleteCustomSpot(spot.id);
        popupNode.appendChild(delBtn);
      }
      return popupNode;
    };

    for (const spot of visibleSpots) {
      const prov = resolveSpotProvenance(spot, props.spotReviews[spot.id]);
      const el = document.createElement("div");
      const srcClass = spot.source ? ` src-${spot.source}` : "";
      el.className = `spot-marker cat-${spot.category} trust-${prov.level}${srcClass}`;
      el.textContent = spot.category === "launch" ? "R" : spot.category === "marina" ? "M" : "⚓";
      el.title = `${spot.name} [${prov.shortLabel}] (${spot.category.toUpperCase()} · ${spot.depthHint})`;

      const popup = new maplibregl.Popup({ offset: 14, closeButton: true, maxWidth: "290px" });
      if (typeof (popup as unknown as { on?: (ev: string, fn: () => void) => void }).on === "function") {
        popup.on("open", () => {
          popup.setDOMContent(createSpotPopupNode(spot));
        });
      } else {
        popup.setDOMContent(createSpotPopupNode(spot));
      }

      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([spot.lon, spot.lat])
        .setPopup(popup)
        .addTo(map);
      anchorageMarkersRef.current.push(marker);
    }
  }, [props.allSpots, props.spotReviews, props.display.showAnchorages, props.display.showLaunches]);

  // AI Route Proposal Ghost Preview overlay on map (Piton preview-before-commit pattern)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    previewMarkersRef.current.forEach(m => m.remove());
    previewMarkersRef.current = [];

    const src = map.isStyleLoaded()
      ? (map.getSource("ai-preview-line") as maplibregl.GeoJSONSource | undefined)
      : undefined;

    const proposal = props.previewProposal;
    if (!proposal || proposal.waypoints.length === 0) {
      src?.setData({ type: "FeatureCollection", features: [] });
      return;
    }

    src?.setData({
      type: "FeatureCollection",
      features:
        proposal.waypoints.length >= 2
          ? [
              {
                type: "Feature",
                properties: {},
                geometry: { type: "LineString", coordinates: proposal.waypoints.map(w => [w.lon, w.lat]) },
              },
            ]
          : [],
    });

    const bounds = new maplibregl.LngLatBounds();
    proposal.waypoints.forEach((wp, idx) => {
      bounds.extend([wp.lon, wp.lat]);
      const el = document.createElement("div");
      el.className = "preview-wp-marker";
      el.textContent = `P${idx + 1}`;
      el.title = `AI Proposal: ${wp.name}`;
      const m = new maplibregl.Marker({ element: el }).setLngLat([wp.lon, wp.lat]).addTo(map);
      previewMarkersRef.current.push(m);
    });

    if (proposal.waypoints.length >= 2) {
      map.fitBounds(bounds, { padding: 90, maxZoom: 12.5, duration: 600 });
    }
  }, [props.previewProposal]);

  // Ruler / Measure line overlay
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !map.isStyleLoaded()) return;
    const src = map.getSource("measure-line") as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    src.setData({
      type: "FeatureCollection",
      features:
        measurePts.length === 2
          ? [
              {
                type: "Feature",
                properties: {},
                geometry: { type: "LineString", coordinates: measurePts.map(p => [p.lon, p.lat]) },
              },
            ]
          : [],
    });
  }, [measurePts]);

  // Fly to selected Panama region & auto-resample live marine grid after landing
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !props.flyTo) return;
    userMovedCameraRef.current = true;
    map.flyTo({ center: [props.flyTo.center[0], props.flyTo.center[1]], zoom: props.flyTo.zoom, duration: 600 });
    if (anyMarineOverlay) {
      const timer = setTimeout(() => void sampleMarineViewport(), 720);
      return () => clearTimeout(timer);
    }
  }, [props.flyTo, anyMarineOverlay, sampleMarineViewport]);

  // Fit bounds to active route & refresh live marine grid for the new corridor
  useEffect(() => {
    const map = mapRef.current;
    if (!map || props.fitTrigger === 0) return;
    if (props.waypoints.length === 0) {
      map.flyTo({ center: [PANAMA_DEFAULT_VIEW.center[0], PANAMA_DEFAULT_VIEW.center[1]], zoom: PANAMA_DEFAULT_VIEW.zoom, duration: 500 });
    } else if (props.waypoints.length === 1) {
      map.flyTo({ center: [props.waypoints[0].lon, props.waypoints[0].lat], zoom: 12, duration: 500 });
    } else {
      const bounds = new maplibregl.LngLatBounds();
      props.waypoints.forEach(w => bounds.extend([w.lon, w.lat]));
      map.fitBounds(bounds, { padding: 80, maxZoom: 13.5, duration: 550 });
    }
    if (anyMarineOverlay) {
      const timer = setTimeout(() => void sampleMarineViewport(), 680);
      return () => clearTimeout(timer);
    }
  }, [props.fitTrigger, props.waypoints, anyMarineOverlay, sampleMarineViewport]);

  const handleLocateMe = () => {
    if (!navigator.geolocation) {
      setGpsStatus("Browser geolocation unavailable");
      return;
    }
    setGpsStatus("Acquiring GPS…");
    navigator.geolocation.getCurrentPosition(
      pos => {
        const { latitude, longitude, accuracy } = pos.coords;
        setGpsStatus(`GPS ±${Math.round(accuracy)}m`);
        const map = mapRef.current;
        if (!map) return;
        gpsMarkerRef.current?.remove();
        const el = document.createElement("div");
        el.className = "gps-marker";
        gpsMarkerRef.current = new maplibregl.Marker({ element: el }).setLngLat([longitude, latitude]).addTo(map);
        map.flyTo({ center: [longitude, latitude], zoom: 13, duration: 650 });
      },
      err => setGpsStatus(`GPS error: ${err.message}`),
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const measureReadout = useMemo(() => {
    if (measurePts.length !== 2) return null;
    const [a, b] = measurePts;
    const nm = haversineDistanceNm(a, b);
    const trueDeg = initialBearingDeg(a, b);
    const dec = estimateMagneticDeclinationDeg((a.lat + b.lat) / 2, (a.lon + b.lon) / 2);
    const magDeg = trueToMagneticDeg(trueDeg, dec);
    return `${nm.toFixed(2)} NM · ${formatBearing(magDeg)}M (${formatBearing(trueDeg)}T)`;
  }, [measurePts]);

  const maxHour = Math.max(0, (marineGrid?.hourlyTimes.length ?? 1) - 1);
  const activeTimeLabel = formatHourBadge(marineGrid?.hourlyTimes[forecastHour], forecastHour);

  return (
    <div
      className={`chart-viewport-shell${dropActive ? " drop-active" : ""}`}
      onDragOver={e => {
        e.preventDefault();
        setDropActive(true);
      }}
      onDragLeave={() => setDropActive(false)}
      onDrop={e => {
        e.preventDefault();
        setDropActive(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          props.onDropFiles(e.dataTransfer.files);
        }
      }}
    >
      <div ref={containerRef} className="chart-map-canvas" data-testid="chart-map-canvas" />

      {mapError && (
        <div className="chart-error-overlay" role="alert">
          <strong>Map viewport unavailable:</strong> {mapError}
        </div>
      )}

      {/* Floating Piton-style top-center tool bar */}
      <div className="floating-tool-pill" role="toolbar" aria-label="Chart interaction mode">
        <button
          type="button"
          className={props.tool === "plot" ? "active" : ""}
          onClick={() => props.onToolChange("plot")}
          title="Click map to drop waypoints (P)"
        >
          + Plot Route <kbd>P</kbd>
        </button>
        <button
          type="button"
          className={props.tool === "spot" ? "active spot" : ""}
          onClick={() => props.onToolChange("spot")}
          title="Click map to save a custom anchorage or boat launch (S)"
        >
          + Spot <kbd>S</kbd>
        </button>
        <button
          type="button"
          className={props.tool === "pan" ? "active" : ""}
          onClick={() => props.onToolChange("pan")}
          title="Pan and inspect without placing waypoints (V)"
        >
          Pan <kbd>V</kbd>
        </button>
        <button
          type="button"
          className={props.tool === "hazard" ? "active warn" : ""}
          onClick={() => props.onToolChange("hazard")}
          title="Drop a reef or hazard pin (H)"
        >
          ! Hazard <kbd>H</kbd>
        </button>
        <button
          type="button"
          className={props.tool === "measure" ? "active" : ""}
          onClick={() => props.onToolChange("measure")}
          title="Measure distance and magnetic bearing between 2 clicks (M)"
        >
          Ruler <kbd>M</kbd>
        </button>
        <button
          type="button"
          className="scan-area-btn"
          disabled={scanLoading}
          onClick={() => void runOverpassScan()}
          title="Scan visible chart area for live OpenStreetMap / OpenSeaMap boat ramps, anchorages & marinas"
        >
          {scanLoading ? "Scanning…" : "⌖ Scan Area"}
        </button>
      </div>

      {/* AI Ghost Proposal Review Banner */}
      {props.previewProposal && (
        <div className="floating-proposal-banner" data-testid="ai-proposal-banner">
          <span>
            ✦ AI Preview: <strong>{props.previewProposal.title}</strong> ({props.previewProposal.waypoints.length} wps)
          </span>
          <button type="button" className="compact-btn primary" onClick={props.onCommitPreviewProposal}>
            Commit to Voyage
          </button>
          <button type="button" className="compact-btn" onClick={props.onDismissPreviewProposal}>
            Dismiss
          </button>
        </div>
      )}

      {/* Measure readout banner */}
      {props.tool === "measure" && (
        <div className="floating-measure-pill">
          {measureReadout
            ? `Measure: ${measureReadout} (click map to start new)`
            : measurePts.length === 1
              ? "Click second point on chart to measure NM & bearing…"
              : "Click two points on chart to measure distance & bearing"}
        </div>
      )}

      {/* Floating Live Marine Vector HUD (Wind / Current / Swell + 48h Forecast Scrubber) */}
      <div className="floating-marine-hud" data-testid="marine-hud">
        <div className="marine-hud-toggles">
          <button
            type="button"
            className={`hud-chip wind${props.display.showWindOverlay ? " active" : ""}`}
            onClick={() =>
              props.onToggleDisplay(
                { showWindOverlay: !props.display.showWindOverlay },
                "Toggle live wind vectors",
              )
            }
            title="Live 10m wind arrows (knots, pointing downwind)"
          >
            Wind
          </button>
          <button
            type="button"
            className={`hud-chip current${props.display.showCurrentOverlay ? " active" : ""}`}
            onClick={() =>
              props.onToggleDisplay(
                { showCurrentOverlay: !props.display.showCurrentOverlay },
                "Toggle live ocean current vectors",
              )
            }
            title="Live ocean current set & drift (knots, flowing towards)"
          >
            Current
          </button>
          <button
            type="button"
            className={`hud-chip swell${props.display.showSwellOverlay ? " active" : ""}`}
            onClick={() =>
              props.onToggleDisplay(
                { showSwellOverlay: !props.display.showSwellOverlay },
                "Toggle live primary swell vectors",
              )
            }
            title="Live primary swell height, period & direction"
          >
            Swell
          </button>
          <button
            type="button"
            className={`hud-chip benthic${props.display.showCoralBenthic ? " active" : ""}`}
            onClick={() =>
              props.onToggleDisplay(
                { showCoralBenthic: !props.display.showCoralBenthic },
                "Toggle Allen Coral Atlas 5m reef & sand benthic map",
              )
            }
            title="Allen Coral Atlas 5m Reef & Sand Benthic map (Sand vs Coral vs Seagrass)"
          >
            Reef/Sand
          </button>
          <button
            type="button"
            className="hud-chip refresh"
            disabled={marineLoading || !anyMarineOverlay}
            onClick={() => void sampleMarineViewport()}
            title="Re-sample Wind, Current & Swell for the current map view"
          >
            {marineLoading ? "Loading…" : "↻ Area"}
          </button>
        </div>

        {props.display.showCoralBenthic && (
          <div className="benthic-legend" data-testid="benthic-legend">
            <span><i className="sw-sand" />Sand</span>
            <span><i className="sw-seagrass" />Seagrass</span>
            <span><i className="sw-coral" />Coral</span>
            <span><i className="sw-rubble" />Rubble</span>
            <span><i className="sw-rock" />Rock</span>
          </div>
        )}

        {anyMarineOverlay && maxHour > 0 && (
          <div className="marine-scrubber">
            <span className="scrubber-time" data-testid="forecast-time-label">
              {activeTimeLabel}
            </span>
            <input
              type="range"
              min={0}
              max={Math.min(48, maxHour)}
              step={1}
              value={forecastHour}
              aria-label="Forecast hour offset"
              onChange={e => setForecastHour(Number(e.target.value))}
            />
            {forecastHour > 0 && (
              <button type="button" className="mini-pill-btn" onClick={() => setForecastHour(0)}>
                Now
              </button>
            )}
          </div>
        )}

        {marineError && <span className="hud-err">{marineError}</span>}
      </div>

      {/* Drag-and-drop import overlay */}
      {dropActive && (
        <div className="chart-drop-overlay">
          <div>Drop `.gpx`, `.geojson`, `.kml`, or Pelorus custody `.json` to load onto chart</div>
        </div>
      )}

      {/* Floating bottom-left Piton-style camera & cursor telemetry pill */}
      <div className="floating-telemetry-pill">
        <span className="coord-readout" data-testid="cursor-coord">
          {cursorCoord ? formatCoordDdm(cursorCoord) : "PANAMA · Move cursor over chart"}
        </span>
        <span className="pill-sep">·</span>
        <span className="zoom-readout">Z{zoomLevel.toFixed(1)}</span>
        <span className="pill-sep">·</span>
        <button
          type="button"
          className="mini-pill-btn"
          onClick={() => {
            const map = mapRef.current;
            if (!map) return;
            map.resetNorth({ duration: 300 });
          }}
          title="Reset chart to North Up"
        >
          N↑
        </button>
        <button
          type="button"
          className="mini-pill-btn"
          onClick={handleLocateMe}
          title="Center on current GPS position"
        >
          GPS
        </button>
        {gpsStatus && <span className="gps-status-chip">{gpsStatus}</span>}
      </div>
    </div>
  );
}
