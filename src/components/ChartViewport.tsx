import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { PANAMA_DEFAULT_VIEW, PANAMA_SPOTS, type PanamaSpot } from "../chart/panama";
import type { ChartDisplaySettings, HazardPin, RouteWaypoint } from "../chart/source";
import { ensurePelorusTileProtocol, TILE_SOURCES } from "../chart/tileCache";
import {
  computeRouteSummary,
  formatBearing,
  formatCoordDdm,
  haversineDistanceNm,
  initialBearingDeg,
  midpointLatLon,
  estimateMagneticDeclinationDeg,
  trueToMagneticDeg,
  type LatLon,
} from "../domain";

export type ChartToolMode = "plot" | "hazard" | "pan" | "measure";

export interface FlyToRequest {
  readonly id: number;
  readonly center: readonly [number, number];
  readonly zoom: number;
}

export interface ChartViewportProps {
  readonly waypoints: readonly RouteWaypoint[];
  readonly hazards: readonly HazardPin[];
  readonly display: ChartDisplaySettings;
  readonly cruiseKnots: number;
  readonly fuelLph: number;
  readonly tool: ChartToolMode;
  readonly selectedWaypointId: string | null;
  readonly flyTo: FlyToRequest | null;
  readonly fitTrigger: number;
  readonly onToolChange: (tool: ChartToolMode) => void;
  readonly onAddWaypoint: (lat: number, lon: number, name?: string, kind?: RouteWaypoint["kind"], notes?: string) => void;
  readonly onSetStartWaypoint: (lat: number, lon: number, name: string, kind: RouteWaypoint["kind"], notes?: string) => void;
  readonly onMoveWaypoint: (id: string, lat: number, lon: number) => void;
  readonly onInsertWaypoint: (afterIndex: number, lat: number, lon: number) => void;
  readonly onSelectWaypoint: (id: string | null) => void;
  readonly onAddHazard: (lat: number, lon: number) => void;
  readonly onDeleteHazard: (id: string) => void;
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
    ],
  };
}

export default function ChartViewport(props: ChartViewportProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const wpMarkersRef = useRef<maplibregl.Marker[]>([]);
  const midMarkersRef = useRef<maplibregl.Marker[]>([]);
  const labelMarkersRef = useRef<maplibregl.Marker[]>([]);
  const hazardMarkersRef = useRef<maplibregl.Marker[]>([]);
  const anchorageMarkersRef = useRef<maplibregl.Marker[]>([]);
  const gpsMarkerRef = useRef<maplibregl.Marker | null>(null);
  const mapReadyRef = useRef(false);

  const [cursorCoord, setCursorCoord] = useState<LatLon | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(PANAMA_DEFAULT_VIEW.zoom);
  const [dropActive, setDropActive] = useState(false);
  const [measurePts, setMeasurePts] = useState<readonly LatLon[]>([]);
  const [gpsStatus, setGpsStatus] = useState<string | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);

  // Keep latest callbacks in refs so map event handlers never re-create the WebGL map
  const propsRef = useRef(props);
  propsRef.current = props;

  const routeSummary = useMemo(
    () => computeRouteSummary(props.waypoints, props.cruiseKnots, props.fuelLph),
    [props.waypoints, props.cruiseKnots, props.fuelLph],
  );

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
      mapReadyRef.current = true;
      // Sync initial route geometry once style is loaded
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
      // Fit to initial starter route cleanly on first load
      const wps = propsRef.current.waypoints;
      if (wps.length >= 2) {
        const bounds = new maplibregl.LngLatBounds();
        wps.forEach(w => bounds.extend([w.lon, w.lat]));
        map.fitBounds(bounds, { padding: 80, maxZoom: 12.5, duration: 0 });
      }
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
      } else if (p.tool === "hazard") {
        p.onAddHazard(lat, lon);
      } else if (p.tool === "measure") {
        setMeasurePts(prev => (prev.length >= 2 ? [{ lat, lon }] : [...prev, { lat, lon }]));
      }
    });

    return () => {
      mapReadyRef.current = false;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Update cursor style based on active tool
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const canvas = map.getCanvas();
    if (props.tool === "plot" || props.tool === "hazard" || props.tool === "measure") {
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
    setVis("layer-ocean-ref", props.display.showOceanContours);
    setVis("layer-seamarks", props.display.showSeamarks);

    if (map.getLayer("layer-satellite")) {
      map.setPaintProperty("layer-satellite", "raster-opacity", showSat ? props.display.satelliteBlend : 0);
    }
    if (map.getLayer("layer-ocean-ref")) {
      map.setPaintProperty("layer-ocean-ref", "raster-opacity", showSat ? 0.78 : 0.95);
    }
  }, [props.display]);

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

    // Clear old markers
    wpMarkersRef.current.forEach(m => m.remove());
    wpMarkersRef.current = [];
    midMarkersRef.current.forEach(m => m.remove());
    midMarkersRef.current = [];
    labelMarkersRef.current.forEach(m => m.remove());
    labelMarkersRef.current = [];

    // Create draggable waypoint markers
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

    // Midpoint "+" split handles & leg callout badges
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

  // Curated Panama boat launches, marinas & anchorages layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    anchorageMarkersRef.current.forEach(m => m.remove());
    anchorageMarkersRef.current = [];

    const visibleSpots = PANAMA_SPOTS.filter(spot =>
      spot.category === "launch" ? props.display.showLaunches : props.display.showAnchorages,
    );

    const buildSpotNote = (spot: PanamaSpot) => {
      const parts = [spot.depthHint];
      if (spot.launchSurface) parts.push(spot.launchSurface.replace("-", " "));
      if (spot.tideWindow) parts.push(spot.tideWindow.replace(/-/g, " "));
      if (spot.holding) parts.push(`holding: ${spot.holding}`);
      return `${parts.join(" · ")} — ${spot.notes}`;
    };

    for (const spot of visibleSpots) {
      const el = document.createElement("div");
      el.className = `spot-marker cat-${spot.category}`;
      el.textContent = spot.category === "launch" ? "R" : spot.category === "marina" ? "M" : "⚓";
      el.title = `${spot.name} (${spot.category.toUpperCase()} · ${spot.depthHint})`;

      const popupNode = document.createElement("div");
      popupNode.className = "chart-popup";
      const badge = document.createElement("span");
      badge.className = `spot-cat-badge cat-${spot.category}`;
      badge.textContent =
        spot.category === "launch"
          ? `BOAT LAUNCH · ${(spot.launchSurface ?? "ramp").replace("-", " ").toUpperCase()}`
          : spot.category === "marina"
            ? "MARINA"
            : "ANCHORAGE";
      const title = document.createElement("strong");
      title.textContent = spot.name;
      const meta = document.createElement("div");
      meta.className = "popup-meta";
      meta.textContent = `${spot.region} (${spot.coast}) · ${spot.depthHint}`;

      popupNode.append(badge, title, meta);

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

      const marker = new maplibregl.Marker({ element: el })
        .setLngLat([spot.lon, spot.lat])
        .setPopup(new maplibregl.Popup({ offset: 14, closeButton: true }).setDOMContent(popupNode))
        .addTo(map);
      anchorageMarkersRef.current.push(marker);
    }
  }, [props.display.showAnchorages, props.display.showLaunches]);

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

  // Fly to selected Panama region
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !props.flyTo) return;
    map.flyTo({ center: [props.flyTo.center[0], props.flyTo.center[1]], zoom: props.flyTo.zoom, duration: 650 });
  }, [props.flyTo]);

  // Fit bounds to active route
  useEffect(() => {
    const map = mapRef.current;
    if (!map || props.fitTrigger === 0) return;
    if (props.waypoints.length === 0) {
      map.flyTo({ center: [PANAMA_DEFAULT_VIEW.center[0], PANAMA_DEFAULT_VIEW.center[1]], zoom: PANAMA_DEFAULT_VIEW.zoom, duration: 500 });
      return;
    }
    if (props.waypoints.length === 1) {
      map.flyTo({ center: [props.waypoints[0].lon, props.waypoints[0].lat], zoom: 12, duration: 500 });
      return;
    }
    const bounds = new maplibregl.LngLatBounds();
    props.waypoints.forEach(w => bounds.extend([w.lon, w.lat]));
    map.fitBounds(bounds, { padding: 80, maxZoom: 13.5, duration: 550 });
  }, [props.fitTrigger, props.waypoints]);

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
      </div>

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
