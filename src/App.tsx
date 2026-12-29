import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AddHazardsAction, AddSpotsAction, FlyToAction, ProposeRouteAction } from "./ai/protocol";
import {
  exportFloatPlanCsv,
  exportSpotsGpx,
  exportVoyageGeoJson,
  exportVoyageGpx,
  exportVoyageKml,
  parseImportedRouteFile,
  parseSpotsPackFile,
  triggerTextDownload,
} from "./chart/io";
import { PANAMA_REGIONS, PANAMA_SPOTS, STARTER_VOYAGES, type PanamaSpot, type SpotCategory } from "./chart/panama";
import {
  resolveSpotProvenance,
  TRUST_LEVEL_META,
  type SpotFieldReview,
  type SpotTrustLevel,
} from "./chart/provenance";
import { currentRevisionOf, currentStateOf } from "./chart/revisions";
import {
  DEFAULT_CHART_DISPLAY,
  EMPTY_VOYAGE_SPEC,
  type ChartBaseLayer,
  type ChartDisplaySettings,
  type RouteWaypoint,
  type VoyageStateSpec,
  type WaypointKind,
} from "./chart/source";
import type { PointMarineWeather } from "./chart/weather";
import AddSpotModal from "./components/AddSpotModal";
import ChartViewport, { type ChartToolMode, type FlyToRequest } from "./components/ChartViewport";
import DownloadLocalModal from "./components/DownloadLocalModal";
import OfflineCacheModal from "./components/OfflineCacheModal";
import PelorusAiPanel from "./components/PelorusAiPanel";
import WeatherPanel from "./components/WeatherPanel";
import {
  DEFAULT_LOCAL_RUNTIME,
  getConfiguredCatalogUrl,
  loadInitialCatalog,
  syncServerCatalog,
  type PelorusRuntimeInfo,
  type SyncedCatalogState,
} from "./runtimeMode";
import {
  computeRouteSummary,
  formatBearing,
  formatDdm,
  formatDurationHours,
  makeId,
  PELORUS_SAFETY_TRUTH,
  sanitizeSlug,
  type LatLon,
} from "./domain";
import { getTileCacheStats, type TileCacheStats } from "./storage/blobStore";
import {
  clearSpotReview,
  loadCustomSpots,
  loadSpotReviews,
  saveCustomSpots,
  saveSpotReview,
} from "./storage/customSpots";
import type { VoyageWorkspaceSnapshot } from "./storage/repository";
import type { VoyageApplication } from "./workspace";

export interface AppProps {
  readonly app: VoyageApplication;
  readonly runtime?: PelorusRuntimeInfo;
}

const WAYPOINT_KINDS: readonly WaypointKind[] = ["waypoint", "launch", "anchorage", "marina", "pass", "reef", "fuel"];

export default function App({ app, runtime = DEFAULT_LOCAL_RUNTIME }: AppProps) {
  const [snapshot, setSnapshot] = useState<VoyageWorkspaceSnapshot>(() => app.getSnapshot());
  const [catalog, setCatalog] = useState<SyncedCatalogState>(() => ({
    spots: PANAMA_SPOTS,
    regions: PANAMA_REGIONS,
    sha256: runtime.catalogSha256,
    syncedAt: null,
    source: "bundled",
  }));
  const [catalogSyncing, setCatalogSyncing] = useState(false);
  const [catalogSyncError, setCatalogSyncError] = useState<string | null>(null);
  const [downloadModalOpen, setDownloadModalOpen] = useState(false);
  const [tool, setTool] = useState<ChartToolMode>("plot");
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [focusMode, setFocusMode] = useState(false);
  const [leftTab, setLeftTab] = useState<"voyages" | "spots">("voyages");
  const [spotFilter, setSpotFilter] = useState<"all" | SpotCategory | "user" | "osm">("all");
  const [spotTrustFilter, setSpotTrustFilter] = useState<"all" | SpotTrustLevel>("all");
  const [spotRegion, setSpotRegion] = useState<string>("all");
  const [spotQuery, setSpotQuery] = useState("");
  const [spotLimit, setSpotLimit] = useState(40);
  const [customSpots, setCustomSpots] = useState<readonly PanamaSpot[]>([]);
  const [discoveredSpots, setDiscoveredSpots] = useState<readonly PanamaSpot[]>([]);
  const [spotReviews, setSpotReviews] = useState<Readonly<Record<string, SpotFieldReview>>>({});
  const [reviewEditor, setReviewEditor] = useState<{
    spotId: string;
    status: "verified" | "flagged";
    note: string;
  } | null>(null);
  const [pendingSpotCoord, setPendingSpotCoord] = useState<LatLon | null>(null);
  const [scanTrigger, setScanTrigger] = useState(0);
  const [rightTab, setRightTab] = useState<"route" | "ai" | "vessel" | "history">("route");
  const [liveWeather, setLiveWeather] = useState<readonly PointMarineWeather[]>([]);
  const [previewProposal, setPreviewProposal] = useState<ProposeRouteAction | null>(null);
  const [selectedWpId, setSelectedWpId] = useState<string | null>(null);
  const [flyTo, setFlyTo] = useState<FlyToRequest | null>(null);
  const [fitTrigger, setFitTrigger] = useState(0);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [cacheModalOpen, setCacheModalOpen] = useState(false);
  const [cacheStats, setCacheStats] = useState<TileCacheStats>({ count: 0, totalBytes: 0 });
  const [online, setOnline] = useState(() => (typeof navigator !== "undefined" ? navigator.onLine : true));
  const [statusMsg, setStatusMsg] = useState<string>("Click anywhere on the chart to drop waypoints · Press S to save custom spots · Click ⌖ Scan Area for live OSM ramps");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const spotsImportRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => app.subscribe(setSnapshot), [app]);

  const refreshCacheStats = useCallback(() => {
    void getTileCacheStats().then(setCacheStats);
  }, []);

  const handleSyncCatalog = useCallback(
    async (targetUrl?: string) => {
      const url = targetUrl || getConfiguredCatalogUrl(runtime);
      setCatalogSyncing(true);
      setCatalogSyncError(null);
      try {
        const synced = await syncServerCatalog(url, !runtime.sessionOnly);
        setCatalog(synced);
        setStatusMsg(
          `Synced ${synced.spots.length} verified spots from server catalog (${synced.sha256.slice(0, 10)})`,
        );
      } catch (err) {
        setCatalogSyncError(err instanceof Error ? err.message : "Catalog sync failed");
      } finally {
        setCatalogSyncing(false);
      }
    },
    [runtime],
  );

  useEffect(() => {
    refreshCacheStats();
    void loadCustomSpots(runtime.sessionOnly).then(setCustomSpots);
    void loadSpotReviews(runtime.sessionOnly).then(setSpotReviews);
    void loadInitialCatalog(runtime.sessionOnly).then(initial => {
      setCatalog(initial);
      // In hosted-web mode, pull live from same-origin /api/catalog/v1/bundle.json;
      // in local mode, silently attempt background refresh from upstream server when online.
      if (runtime.mode === "hosted-web") {
        void syncServerCatalog(runtime.catalogEndpoint, false)
          .then(setCatalog)
          .catch(() => undefined);
      } else if (typeof navigator === "undefined" || navigator.onLine) {
        const upstream = getConfiguredCatalogUrl(runtime);
        if (upstream && !upstream.startsWith("/")) {
          void syncServerCatalog(upstream, true)
            .then(setCatalog)
            .catch(() => undefined);
        }
      }
    });
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [refreshCacheStats, runtime]);

  const activeVoyage = useMemo(
    () => snapshot.voyages.find(v => v.id === snapshot.activeVoyageId) ?? snapshot.voyages[0] ?? null,
    [snapshot],
  );

  const activeState: VoyageStateSpec = useMemo(
    () => (activeVoyage ? currentStateOf(activeVoyage) : EMPTY_VOYAGE_SPEC),
    [activeVoyage],
  );

  const activeRevision = useMemo(
    () => (activeVoyage ? currentRevisionOf(activeVoyage) : null),
    [activeVoyage],
  );

  const summary = useMemo(
    () => computeRouteSummary(activeState.waypoints, activeState.vessel.cruiseKnots, activeState.vessel.fuelLph),
    [activeState],
  );

  const canUndo = Boolean(activeRevision?.parentRevisionId);
  const canRedo = Boolean(
    activeVoyage && activeVoyage.revisions.some(r => r.parentRevisionId === activeVoyage.currentRevisionId),
  );

  const commitNextState = useCallback(
    async (nextState: VoyageStateSpec, summaryText: string) => {
      if (!activeVoyage) return;
      setErrorMsg(null);
      try {
        await app.commitProposal({
          voyageId: activeVoyage.id,
          expectedRevisionId: activeVoyage.currentRevisionId,
          idempotencyKey: makeId("cmd"),
          units: "nm",
          summary: summaryText,
          state: nextState,
        });
        setStatusMsg(summaryText);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Failed committing revision");
      }
    },
    [app, activeVoyage],
  );

  const handleAddWaypoint = useCallback(
    (lat: number, lon: number, name?: string, kind: WaypointKind = "waypoint", notes?: string) => {
      const idx = activeState.waypoints.length + 1;
      const wp: RouteWaypoint = {
        id: makeId("wp"),
        name: name || `WP ${idx}`,
        lat,
        lon,
        kind,
        ...(notes ? { notes } : {}),
      };
      void commitNextState(
        { ...activeState, waypoints: [...activeState.waypoints, wp] },
        `Add waypoint ${wp.name}`,
      );
      setSelectedWpId(wp.id);
    },
    [activeState, commitNextState],
  );

  const handleSetStartWaypoint = useCallback(
    (lat: number, lon: number, name: string, kind: WaypointKind, notes?: string) => {
      const wp: RouteWaypoint = {
        id: makeId("wp"),
        name,
        lat,
        lon,
        kind,
        ...(notes ? { notes } : {}),
      };
      const waypoints = [wp, ...activeState.waypoints];
      void commitNextState({ ...activeState, waypoints }, `Set launch/start: ${name}`);
      setSelectedWpId(wp.id);
    },
    [activeState, commitNextState],
  );

  const allSpots = useMemo<readonly PanamaSpot[]>(
    () => [...customSpots, ...catalog.spots, ...discoveredSpots],
    [customSpots, catalog.spots, discoveredSpots],
  );

  const handleSaveCustomSpot = useCallback(async (spot: PanamaSpot) => {
    const next = await saveCustomSpots([{ ...spot, source: "user" }, ...customSpots], runtime.sessionOnly);
    setCustomSpots(next);
    setDiscoveredSpots(prev => prev.filter(s => s.id !== spot.id));
    setPendingSpotCoord(null);
    setStatusMsg(
      runtime.sessionOnly
        ? `Pinned ${spot.name} in this session (Download Local to save permanently)`
        : `Saved custom ${spot.category}: ${spot.name}`,
    );
  }, [customSpots, runtime.sessionOnly]);

  const handleDeleteCustomSpot = useCallback(async (id: string) => {
    const next = await saveCustomSpots(customSpots.filter(s => s.id !== id), runtime.sessionOnly);
    setCustomSpots(next);
    setStatusMsg("Removed custom spot");
  }, [customSpots, runtime.sessionOnly]);

  const handleSetSpotReview = useCallback(
    async (spotId: string, status: "verified" | "flagged", note?: string) => {
      const next = await saveSpotReview(
        spotReviews,
        {
          spotId,
          status,
          ...(note?.trim() ? { note: note.trim() } : {}),
          updatedAt: new Date().toISOString(),
        },
        runtime.sessionOnly,
      );
      setSpotReviews(next);
      setReviewEditor(null);
      const target = allSpots.find(s => s.id === spotId);
      setStatusMsg(
        status === "verified"
          ? `Field-verified: ${target?.name ?? spotId}`
          : `Flagged caution on: ${target?.name ?? spotId}`,
      );
    },
    [spotReviews, allSpots, runtime.sessionOnly],
  );

  const handleClearSpotReview = useCallback(
    async (spotId: string) => {
      const next = await clearSpotReview(spotReviews, spotId, runtime.sessionOnly);
      setSpotReviews(next);
      setReviewEditor(null);
      setStatusMsg("Cleared field verification status");
    },
    [spotReviews, runtime.sessionOnly],
  );

  const handleImportSpotsPack = useCallback(async (files: FileList) => {
    setErrorMsg(null);
    const imported: PanamaSpot[] = [];
    for (const file of Array.from(files)) {
      try {
        const text = await file.text();
        imported.push(...parseSpotsPackFile(file.name, text));
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : `Failed importing spots from ${file.name}`);
      }
    }
    if (imported.length > 0) {
      const next = await saveCustomSpots([...imported, ...customSpots], runtime.sessionOnly);
      setCustomSpots(next);
      setSpotFilter("user");
      setStatusMsg(`Imported ${imported.length} anchorages/launches into My Spots`);
    }
  }, [customSpots, runtime.sessionOnly]);

  const handleCommitAiSpots = useCallback(
    async (proposal: AddSpotsAction) => {
      const next = await saveCustomSpots([...proposal.spots, ...customSpots], runtime.sessionOnly);
      setCustomSpots(next);
      setLeftTab("spots");
      setSpotFilter("user");
      setStatusMsg(`Saved ${proposal.spots.length} Pelorus AI spot(s) to My Spots`);
    },
    [customSpots, runtime.sessionOnly],
  );

  const spotRegions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of allSpots) {
      counts.set(s.region, (counts.get(s.region) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [allSpots]);

  const baseFilteredSpots = useMemo(() => {
    const q = spotQuery.trim().toLowerCase();
    return allSpots.filter(s => {
      if (spotRegion !== "all" && s.region !== spotRegion) return false;
      if (spotFilter === "user" && s.source !== "user") return false;
      else if (spotFilter === "osm" && s.source !== "osm" && s.source !== "benthic") return false;
      else if (
        (spotFilter === "launch" || spotFilter === "anchorage" || spotFilter === "marina") &&
        s.category !== spotFilter
      ) {
        return false;
      }
      if (!q) return true;
      const reviewNote = spotReviews[s.id]?.note ?? "";
      const hay = `${s.name} ${s.region} ${s.coast} ${s.notes} ${s.launchSurface ?? ""} ${s.vehicleNote ?? ""} ${s.holding ?? ""} ${s.protection ?? ""} ${reviewNote}`.toLowerCase();
      return hay.includes(q);
    });
  }, [allSpots, spotFilter, spotRegion, spotQuery, spotReviews]);

  const spotTrustCounts = useMemo(() => {
    const counts: Record<SpotTrustLevel, number> = {
      field: 0,
      verified: 0,
      satellite: 0,
      candidate: 0,
      flagged: 0,
    };
    for (const s of baseFilteredSpots) {
      const prov = resolveSpotProvenance(s, spotReviews[s.id]);
      counts[prov.level] += 1;
    }
    return counts;
  }, [baseFilteredSpots, spotReviews]);

  const filteredSpots = useMemo(() => {
    if (spotTrustFilter === "all") return baseFilteredSpots;
    return baseFilteredSpots.filter(s => resolveSpotProvenance(s, spotReviews[s.id]).level === spotTrustFilter);
  }, [baseFilteredSpots, spotTrustFilter, spotReviews]);

  const visibleSpots = useMemo(
    () => filteredSpots.slice(0, spotLimit),
    [filteredSpots, spotLimit],
  );

  const handleMoveWaypoint = useCallback(
    (id: string, lat: number, lon: number) => {
      const target = activeState.waypoints.find(w => w.id === id);
      if (!target) return;
      const waypoints = activeState.waypoints.map(w => (w.id === id ? { ...w, lat, lon } : w));
      void commitNextState({ ...activeState, waypoints }, `Move ${target.name}`);
    },
    [activeState, commitNextState],
  );

  const handleInsertWaypoint = useCallback(
    (afterIndex: number, lat: number, lon: number) => {
      const wp: RouteWaypoint = {
        id: makeId("wp"),
        name: `WP ${afterIndex + 2}`,
        lat,
        lon,
        kind: "waypoint",
      };
      const waypoints = [
        ...activeState.waypoints.slice(0, afterIndex + 1),
        wp,
        ...activeState.waypoints.slice(afterIndex + 1),
      ];
      void commitNextState({ ...activeState, waypoints }, `Insert waypoint on leg ${afterIndex + 1}`);
      setSelectedWpId(wp.id);
    },
    [activeState, commitNextState],
  );

  const handleDeleteWaypoint = useCallback(
    (id: string) => {
      const target = activeState.waypoints.find(w => w.id === id);
      const waypoints = activeState.waypoints.filter(w => w.id !== id);
      void commitNextState({ ...activeState, waypoints }, `Delete ${target?.name ?? "waypoint"}`);
      if (selectedWpId === id) setSelectedWpId(null);
    },
    [activeState, commitNextState, selectedWpId],
  );

  const handleReverseRoute = useCallback(() => {
    if (activeState.waypoints.length < 2) return;
    void commitNextState(
      { ...activeState, waypoints: [...activeState.waypoints].reverse() },
      "Reverse route direction",
    );
  }, [activeState, commitNextState]);

  const handleClearRoute = useCallback(() => {
    if (activeState.waypoints.length === 0) return;
    void commitNextState({ ...activeState, waypoints: [] }, "Clear waypoints");
    setSelectedWpId(null);
  }, [activeState, commitNextState]);

  const handleAddHazard = useCallback(
    (lat: number, lon: number) => {
      const num = activeState.hazards.length + 1;
      const hz = {
        id: makeId("hz"),
        label: `Reef / Hazard ${num}`,
        lat,
        lon,
        severity: "danger" as const,
        notes: "User-marked hazard — verify visually",
      };
      void commitNextState({ ...activeState, hazards: [...activeState.hazards, hz] }, `Mark hazard ${hz.label}`);
    },
    [activeState, commitNextState],
  );

  const handleDeleteHazard = useCallback(
    (id: string) => {
      const hazards = activeState.hazards.filter(h => h.id !== id);
      void commitNextState({ ...activeState, hazards }, "Remove hazard pin");
    },
    [activeState, commitNextState],
  );

  const handleCommitAiRoute = useCallback(
    async (proposal: ProposeRouteAction, asNewVoyage: boolean) => {
      const mergedVessel = proposal.vessel
        ? { ...activeState.vessel, ...proposal.vessel }
        : activeState.vessel;
      const nextState: VoyageStateSpec = {
        ...activeState,
        vessel: mergedVessel,
        waypoints: proposal.waypoints,
        hazards: proposal.hazards ? [...activeState.hazards, ...proposal.hazards] : activeState.hazards,
        notes: proposal.rationale || activeState.notes,
      };
      if (asNewVoyage) {
        await app.createVoyage(proposal.title, nextState, `Pelorus AI route: ${proposal.title}`);
        setStatusMsg(`Created new voyage from Pelorus AI: ${proposal.title}`);
      } else {
        await commitNextState(nextState, `Pelorus AI: ${proposal.title}`);
      }
      setPreviewProposal(null);
      setFitTrigger(n => n + 1);
    },
    [app, activeState, commitNextState],
  );

  const handleCommitAiHazards = useCallback(
    async (proposal: AddHazardsAction) => {
      await commitNextState(
        { ...activeState, hazards: [...activeState.hazards, ...proposal.hazards] },
        `Pelorus AI hazards: ${proposal.title}`,
      );
    },
    [activeState, commitNextState],
  );

  const handleAiFlyTo = useCallback((action: FlyToAction) => {
    setFlyTo({ id: Date.now(), center: [action.lon, action.lat], zoom: action.zoom });
  }, []);

  const updateDisplay = useCallback(
    (patch: Partial<ChartDisplaySettings>, label = "Update chart display") => {
      void commitNextState({ ...activeState, display: { ...activeState.display, ...patch } }, label);
    },
    [activeState, commitNextState],
  );

  const handleImportFiles = useCallback(
    async (files: FileList | readonly File[]) => {
      setErrorMsg(null);
      const list = Array.from(files);
      for (const file of list) {
        try {
          const text = await file.text();
          // Check if it's a Pelorus portable custody packet first
          if (file.name.endsWith(".json") && text.includes("pelorus-custody/v1")) {
            const imported = await app.importCustody(JSON.parse(text));
            setStatusMsg(`Imported verified custody voyage: ${imported.name}`);
            setFitTrigger(n => n + 1);
            continue;
          }
          const parsed = parseImportedRouteFile(file.name, text);
          const created = await app.createVoyage(
            parsed.name,
            {
              ...EMPTY_VOYAGE_SPEC,
              vessel: activeState.vessel,
              display: activeState.display,
              waypoints: parsed.waypoints,
              hazards: parsed.hazards,
              notes: `Imported from ${file.name}`,
            },
            `Import ${file.name} (${parsed.waypoints.length} waypoints)`,
          );
          setStatusMsg(`Imported ${created.name} (${parsed.waypoints.length} waypoints)`);
          setFitTrigger(n => n + 1);
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : `Failed importing ${file.name}`);
        }
      }
    },
    [app, activeState.vessel, activeState.display],
  );

  // Keyboard shortcuts (Piton workbench style)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (!activeVoyage) return;
        if (e.shiftKey) void app.redo(activeVoyage.id);
        else void app.undo(activeVoyage.id);
        return;
      }
      const k = e.key.toLowerCase();
      if (k === "p") setTool("plot");
      else if (k === "s") setTool("spot");
      else if (k === "v") setTool("pan");
      else if (k === "h") setTool("hazard");
      else if (k === "m") setTool("measure");
      else if (k === "a") {
        setFocusMode(false);
        setRightOpen(true);
        setRightTab("ai");
      }
      else if (k === "f") setFocusMode(prev => !prev);
      else if (k === "escape") {
        setExportMenuOpen(false);
        setSelectedWpId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [app, activeVoyage]);

  const handleNewBlankVoyage = async () => {
    const doc = await app.createVoyage(
      `Panama Route ${snapshot.voyages.length + 1}`,
      { ...EMPTY_VOYAGE_SPEC, display: DEFAULT_CHART_DISPLAY },
      "Create blank Panama route",
    );
    setSelectedWpId(null);
    setTool("plot");
    setStatusMsg(`Created ${doc.name} — click anywhere on the chart to drop waypoints`);
  };

  const handleExport = async (kind: "gpx" | "geojson" | "kml" | "csv" | "custody") => {
    setExportMenuOpen(false);
    if (!activeVoyage) return;
    const slug = sanitizeSlug(activeVoyage.name);
    if (kind === "gpx") {
      triggerTextDownload(`${slug}.gpx`, exportVoyageGpx(activeVoyage.name, activeState), "application/gpx+xml");
      setStatusMsg(`Exported ${slug}.gpx (ready for Navionics, OsmAnd, Garmin, Raymarine)`);
    } else if (kind === "geojson") {
      triggerTextDownload(`${slug}.geojson`, exportVoyageGeoJson(activeVoyage.name, activeState), "application/geo+json");
      setStatusMsg(`Exported ${slug}.geojson`);
    } else if (kind === "kml") {
      triggerTextDownload(`${slug}.kml`, exportVoyageKml(activeVoyage.name, activeState), "application/vnd.google-earth.kml+xml");
      setStatusMsg(`Exported ${slug}.kml for Google Earth`);
    } else if (kind === "csv") {
      triggerTextDownload(`${slug}-float-plan.csv`, exportFloatPlanCsv(activeVoyage.name, activeState), "text/csv");
      setStatusMsg(`Exported ${slug}-float-plan.csv`);
    } else {
      const packet = await app.exportCustody(activeVoyage.id);
      triggerTextDownload(
        `${slug}.pelorus-custody.json`,
        JSON.stringify(packet, null, 2),
        "application/json",
      );
      setStatusMsg(`Exported SHA-256 verified custody packet (${packet.sha256.slice(0, 12)})`);
    }
  };

  const showLeft = !focusMode && leftOpen;
  const showRight = !focusMode && rightOpen;

  return (
    <div className="pelorus-shell" data-testid="pelorus-shell">
      {/* ==================== 44px PITON-STYLE TOPBAR ==================== */}
      <header className="v2-topbar">
        <div className="v2-tb-left">
          <div className="v2-brand-static">
            <span className="v2-brand-mark" aria-hidden="true">
              N
            </span>
            <span>PELORUS</span>
          </div>
          <span className="v2-crumb-sep">/</span>
          <h1 className="v2-crumb-title" title={activeVoyage?.name ?? "No active voyage"}>
            {activeVoyage?.name ?? "Panama Chart Workbench"}
          </h1>
          <span className="rev-badge" title={`Current immutable revision: ${activeRevision?.revisionId ?? "none"}`}>
            {activeRevision ? activeRevision.revisionId.slice(0, 12) : "no-rev"}
          </span>
          <span className={`net-badge ${online ? "online" : "offline"}`}>
            {runtime.sessionOnly
              ? `WEB SESSION · ${catalog.spots.length} spots`
              : `${online ? "LOCAL" : "OFFLINE"} · ${cacheStats.count} tiles`}
          </span>
        </div>

        <div className="v2-tb-right">
          <button
            type="button"
            className={`tb-btn ${runtime.sessionOnly ? "primary" : ""}`}
            onClick={() => setDownloadModalOpen(true)}
            title={
              runtime.sessionOnly
                ? "Download Pelorus locally to keep your routes/spots private & offline while syncing this server's data"
                : "Sync latest verified launches & anchorages from hosted Pelorus server"
            }
          >
            {runtime.sessionOnly ? "⬇ Download Local" : "↻ Data Sync"}
          </button>
          <button
            type="button"
            className={`tb-btn ai-launch-btn${rightTab === "ai" && showRight ? " active" : ""}`}
            onClick={() => {
              setFocusMode(false);
              setRightOpen(true);
              setRightTab("ai");
            }}
            title="Open Pelorus AI Copilot (A)"
          >
            ✦ Pelorus AI
          </button>
          <button
            type="button"
            className="tb-btn"
            disabled={!canUndo}
            onClick={() => activeVoyage && void app.undo(activeVoyage.id)}
            title="Undo last revision (Ctrl+Z)"
          >
            ↶ Undo
          </button>
          <button
            type="button"
            className="tb-btn"
            disabled={!canRedo}
            onClick={() => activeVoyage && void app.redo(activeVoyage.id)}
            title="Redo revision (Ctrl+Shift+Z)"
          >
            ↷ Redo
          </button>
          <button
            type="button"
            className="tb-btn"
            onClick={() => setFitTrigger(n => n + 1)}
            title="Fit viewport to active route"
          >
            Fit Route
          </button>
          <button
            type="button"
            className="tb-btn"
            onClick={() => setCacheModalOpen(true)}
            title="Download Satellite, Bathymetry & OpenSeaMap tiles along this route for offline use"
          >
            Offline Cache
          </button>
          <button
            type="button"
            className="tb-btn"
            onClick={() => fileInputRef.current?.click()}
            title="Import GPX, GeoJSON, KML, or Pelorus Custody JSON"
          >
            Import
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".gpx,.geojson,.kml,.json"
            multiple
            hidden
            onChange={e => {
              if (e.target.files) void handleImportFiles(e.target.files);
              e.target.value = "";
            }}
          />

          <div className="export-wrap">
            <button
              type="button"
              className="tb-btn primary"
              onClick={() => setExportMenuOpen(prev => !prev)}
            >
              Export ▾
            </button>
            {exportMenuOpen && (
              <div className="export-menu" role="menu">
                <button type="button" onClick={() => void handleExport("gpx")}>
                  <strong>GPX 1.1 Route</strong>
                  <small>Navionics, OsmAnd, Garmin, Raymarine</small>
                </button>
                <button type="button" onClick={() => void handleExport("csv")}>
                  <strong>Float Plan CSV</strong>
                  <small>Leg distances, °M/°T bearings, ETE, fuel</small>
                </button>
                <button type="button" onClick={() => void handleExport("kml")}>
                  <strong>Google Earth KML</strong>
                  <small>Inspect route over 3D satellite imagery</small>
                </button>
                <button type="button" onClick={() => void handleExport("geojson")}>
                  <strong>GeoJSON</strong>
                  <small>QGIS / custom web GIS pipelines</small>
                </button>
                <button type="button" onClick={() => void handleExport("custody")}>
                  <strong>Custody Packet (.json)</strong>
                  <small>Full SHA-256 immutable revision archive</small>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            className={`tb-btn${focusMode ? " active" : ""}`}
            onClick={() => setFocusMode(f => !f)}
            title="Toggle full-bleed chart Focus mode (F)"
          >
            {focusMode ? "Exit Focus" : "Focus"}
          </button>
        </div>
      </header>

      {/* ==================== WORKBENCH BODY ==================== */}
      <div
        className={`workbench-body${showLeft ? " has-left" : ""}${showRight ? " has-right" : ""}`}
      >
        {/* LEFT RAIL: VOYAGES/LAYERS + LAUNCHES & ANCHORAGES DIRECTORY */}
        {showLeft && (
          <aside className="rail rail-left" aria-label="Voyages, Boat Launches and Anchorages">
            <div className="rail-tabs rail-tabs-2" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={leftTab === "voyages"}
                className={leftTab === "voyages" ? "active" : ""}
                onClick={() => setLeftTab("voyages")}
              >
                Voyages &amp; Layers
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={leftTab === "spots"}
                className={leftTab === "spots" ? "active" : ""}
                onClick={() => setLeftTab("spots")}
              >
                Launches &amp; Spots ({allSpots.length})
              </button>
            </div>

            {leftTab === "spots" ? (
              <div className="rail-scroll">
                <section className="panel-section">
                  <div className="spot-toolbar">
                    <button
                      type="button"
                      className="compact-btn accent"
                      onClick={() => setScanTrigger(n => n + 1)}
                      title="Scan visible area for live OSM ramps/anchorages AND 5m Allen Coral Atlas reef sand pockets"
                    >
                      ⌖ Scan Area (OSM + Sand)
                    </button>
                    <button
                      type="button"
                      className="compact-btn primary"
                      onClick={() => setTool("spot")}
                      title="Click map to pin a custom anchorage or boat ramp (S)"
                    >
                      + Drop Spot
                    </button>
                  </div>
                  <div className="spot-toolbar">
                    <button
                      type="button"
                      className="compact-btn"
                      onClick={() => spotsImportRef.current?.click()}
                      title="Import community GPX / KML / GeoJSON anchorage pack into My Spots"
                    >
                      Import GPX Pack
                    </button>
                    <button
                      type="button"
                      className="compact-btn"
                      disabled={customSpots.length === 0}
                      onClick={() =>
                        triggerTextDownload(
                          "pelorus-my-spots.gpx",
                          exportSpotsGpx(customSpots, spotReviews),
                          "application/gpx+xml",
                        )
                      }
                      title="Export My Spots as GPX waypoints"
                    >
                      Export ({customSpots.length})
                    </button>
                    <input
                      ref={spotsImportRef}
                      type="file"
                      accept=".gpx,.kml,.geojson,.json"
                      multiple
                      hidden
                      onChange={e => {
                        if (e.target.files) void handleImportSpotsPack(e.target.files);
                        e.target.value = "";
                      }}
                    />
                  </div>
                  <input
                    type="search"
                    className="spot-search-input"
                    placeholder="Search Panama, Costa Rica, Colombia, ramp, marina…"
                    value={spotQuery}
                    onChange={e => {
                      setSpotQuery(e.target.value);
                      setSpotLimit(40);
                    }}
                    aria-label="Search Panama, Costa Rica, and Colombia launches and anchorages"
                  />
                  <select
                    className="spot-region-select"
                    value={spotRegion}
                    onChange={e => {
                      setSpotRegion(e.target.value);
                      setSpotLimit(40);
                    }}
                    aria-label="Filter spots by region"
                  >
                    <option value="all">All Regions ({allSpots.length})</option>
                    {spotRegions.map(([reg, count]) => (
                      <option key={reg} value={reg}>
                        {reg} ({count})
                      </option>
                    ))}
                  </select>
                  <div className="spot-filter-bar spot-filter-6">
                    {(["all", "launch", "anchorage", "marina", "user", "osm"] as const).map(cat => (
                      <button
                        key={cat}
                        type="button"
                        className={spotFilter === cat ? "active" : ""}
                        onClick={() => {
                          setSpotFilter(cat);
                          setSpotLimit(40);
                        }}
                      >
                        {cat === "all"
                          ? "All"
                          : cat === "launch"
                            ? "Ramps"
                            : cat === "anchorage"
                              ? "Anchors"
                              : cat === "marina"
                                ? "Marinas"
                                : cat === "user"
                                  ? `Mine (${customSpots.length})`
                                  : `Scan (${discoveredSpots.length})`}
                      </button>
                    ))}
                  </div>
                  <div className="spot-trust-bar" role="group" aria-label="Filter spots by legitimacy level">
                    {(["all", "verified", "satellite", "candidate", "field", "flagged"] as const).map(tier => {
                      const count = tier === "all" ? baseFilteredSpots.length : spotTrustCounts[tier];
                      const meta = tier === "all" ? null : TRUST_LEVEL_META[tier];
                      return (
                        <button
                          key={tier}
                          type="button"
                          className={`trust-filter-btn${tier !== "all" ? ` trust-${tier}` : ""}${spotTrustFilter === tier ? " active" : ""}`}
                          title={meta ? meta.description : "Show all verification tiers"}
                          onClick={() => {
                            setSpotTrustFilter(tier);
                            setSpotLimit(40);
                          }}
                        >
                          {tier === "all" ? `All (${count})` : `${meta!.short} (${count})`}
                        </button>
                      );
                    })}
                  </div>
                  <div className="spot-list">
                    {visibleSpots.map(spot => {
                      const prov = resolveSpotProvenance(spot, spotReviews[spot.id]);
                      const editingThis = reviewEditor?.spotId === spot.id;
                      return (
                      <div key={spot.id} className={`spot-card trust-card-${prov.level}${spot.source ? ` src-${spot.source}` : ""}`}>
                        <div
                          className="spot-card-head"
                          onClick={() => setFlyTo({ id: Date.now(), center: [spot.lon, spot.lat], zoom: 12.8 })}
                          title="Click to zoom chart to this spot"
                        >
                          <div className="spot-badge-group">
                            <span className={`spot-cat-badge cat-${spot.category}`}>
                              {spot.category === "launch"
                                ? (spot.launchSurface ?? "launch").replace("-", " ")
                                : spot.category}
                            </span>
                            <span className={`trust-pill trust-${prov.level}`} title={prov.summary}>
                              {prov.shortLabel}
                            </span>
                          </div>
                          <small className={`coast-tag coast-${spot.coast.toLowerCase()}`}>{spot.region}</small>
                        </div>
                        <button
                          type="button"
                          className="spot-title-btn"
                          onClick={() => setFlyTo({ id: Date.now(), center: [spot.lon, spot.lat], zoom: 12.8 })}
                        >
                          <strong>{spot.name}</strong>
                          <small>{spot.depthHint}{spot.tideWindow ? ` · ${spot.tideWindow.replace(/-/g, " ")}` : ""}</small>
                        </button>
                        {spot.vehicleNote && <div className="spot-meta-line">{spot.vehicleNote}</div>}
                        {spot.protection && <div className="spot-meta-line">{spot.protection}</div>}

                        {prov.fieldReview && (
                          <div className={`spot-field-banner status-${prov.fieldReview.status}`}>
                            <span>
                              {prov.fieldReview.status === "verified" ? "✓ Verified" : "⚠ Flagged"} (
                              {prov.fieldReview.updatedAt.slice(0, 10)})
                              {prov.fieldReview.note ? `: ${prov.fieldReview.note}` : ""}
                            </span>
                            <button
                              type="button"
                              className="tiny-link-btn"
                              onClick={() => void handleClearSpotReview(spot.id)}
                              title="Clear your field verification status"
                            >
                              Reset
                            </button>
                          </div>
                        )}

                        <div className="spot-sources-row" title={prov.summary}>
                          {prov.sources.map((src, idx) =>
                            src.url ? (
                              <a
                                key={`${src.kind}-${idx}`}
                                href={src.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={`source-chip src-kind-${src.kind}`}
                                title={src.detail ?? src.label}
                              >
                                {src.label} ↗
                              </a>
                            ) : (
                              <span
                                key={`${src.kind}-${idx}`}
                                className={`source-chip src-kind-${src.kind}`}
                                title={src.detail ?? src.label}
                              >
                                {src.label}
                              </span>
                            ),
                          )}
                        </div>

                        <div className="spot-verify-links">
                          <span className="verify-links-label">Verify:</span>
                          {prov.verifyLinks.map(link => (
                            <a
                              key={link.id}
                              href={link.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={link.title}
                            >
                              {link.label} ↗
                            </a>
                          ))}
                        </div>

                        <div className="spot-card-actions">
                          <button
                            type="button"
                            className="compact-btn primary"
                            onClick={() => {
                              handleSetStartWaypoint(spot.lat, spot.lon, spot.name, spot.category, `${spot.depthHint} — ${spot.notes}`);
                              setFlyTo({ id: Date.now(), center: [spot.lon, spot.lat], zoom: 11.5 });
                            }}
                          >
                            Start Here
                          </button>
                          <button
                            type="button"
                            className="compact-btn accent"
                            onClick={() => {
                              handleAddWaypoint(spot.lat, spot.lon, spot.name, spot.category, `${spot.depthHint} — ${spot.notes}`);
                              setFlyTo({ id: Date.now(), center: [spot.lon, spot.lat], zoom: 11.5 });
                            }}
                          >
                            + Add Stop
                          </button>
                        </div>

                        <div className="spot-logbook-actions">
                          <button
                            type="button"
                            className={`compact-btn${prov.fieldReview?.status === "verified" ? " primary" : ""}`}
                            onClick={() =>
                              setReviewEditor({
                                spotId: spot.id,
                                status: "verified",
                                note: prov.fieldReview?.note ?? "",
                              })
                            }
                            title="Mark personally field-verified with optional logbook note"
                          >
                            ✓ Verify
                          </button>
                          <button
                            type="button"
                            className={`compact-btn${prov.fieldReview?.status === "flagged" ? " danger" : ""}`}
                            onClick={() =>
                              setReviewEditor({
                                spotId: spot.id,
                                status: "flagged",
                                note: prov.fieldReview?.note ?? "",
                              })
                            }
                            title="Flag an issue (shoaling, private gate, damaged ramp, bad holding)"
                          >
                            ⚠ Flag
                          </button>
                        </div>

                        {editingThis && reviewEditor && (
                          <form
                            className="spot-review-editor"
                            onSubmit={e => {
                              e.preventDefault();
                              void handleSetSpotReview(spot.id, reviewEditor.status, reviewEditor.note);
                            }}
                          >
                            <input
                              type="text"
                              value={reviewEditor.note}
                              placeholder={
                                reviewEditor.status === "verified"
                                  ? "Optional field note (holding, ramp fee, depth)…"
                                  : "Why flag? (ramp closed, shoal, private dock…)"
                              }
                              aria-label="Field verification note"
                              onChange={e =>
                                setReviewEditor({ ...reviewEditor, note: e.target.value })
                              }
                            />
                            <div className="spot-review-editor-btns">
                              <button
                                type="submit"
                                className={`compact-btn ${reviewEditor.status === "verified" ? "primary" : "danger"}`}
                              >
                                Save {reviewEditor.status === "verified" ? "Verified" : "Flag"}
                              </button>
                              <button
                                type="button"
                                className="compact-btn"
                                onClick={() => setReviewEditor(null)}
                              >
                                Cancel
                              </button>
                            </div>
                          </form>
                        )}

                        {(spot.source === "osm" || spot.source === "benthic") && (
                          <button
                            type="button"
                            className="compact-btn"
                            onClick={() => void handleSaveCustomSpot(spot)}
                          >
                            ★ Save to My Spots
                          </button>
                        )}
                        {spot.source === "user" && (
                          <button
                            type="button"
                            className="compact-btn danger"
                            onClick={() => void handleDeleteCustomSpot(spot.id)}
                          >
                            Delete Saved Spot
                          </button>
                        )}
                      </div>
                      );
                    })}
                    {filteredSpots.length > visibleSpots.length && (
                      <button
                        type="button"
                        className="compact-btn accent"
                        onClick={() => setSpotLimit(n => n + 60)}
                      >
                        Show more ({filteredSpots.length - visibleSpots.length} remaining)
                      </button>
                    )}
                    {filteredSpots.length === 0 && (
                      <div className="empty-box">
                        No spots match. Try clicking <strong>⌖ Scan Area (OSM)</strong> or <strong>+ Drop Spot</strong>.
                      </div>
                    )}
                  </div>
                </section>
              </div>
            ) : (
            <div className="rail-scroll">
            <section className="panel-section">
              <div className="section-head">
                <h3>Voyages ({snapshot.voyages.length})</h3>
                <button type="button" className="compact-btn primary" onClick={() => void handleNewBlankVoyage()}>
                  + New
                </button>
              </div>
              <div className="voyage-list">
                {snapshot.voyages.map(v => {
                  const st = currentStateOf(v);
                  const sum = computeRouteSummary(st.waypoints, st.vessel.cruiseKnots, st.vessel.fuelLph);
                  const isActive = v.id === activeVoyage?.id;
                  return (
                    <div key={v.id} className={`voyage-item${isActive ? " active" : ""}`}>
                      <button
                        type="button"
                        className="voyage-select-btn"
                        onClick={() => {
                          void app.selectVoyage(v.id);
                          setSelectedWpId(null);
                          setFitTrigger(n => n + 1);
                        }}
                      >
                        <strong>{v.name}</strong>
                        <small>
                          {st.waypoints.length} wps · {sum.totalNm.toFixed(1)} NM · {formatDurationHours(sum.totalHours)}
                        </small>
                      </button>
                      <div className="voyage-item-actions">
                        <button
                          type="button"
                          className="tiny-icon-btn"
                          title="Duplicate voyage"
                          onClick={() => void app.duplicateVoyage(v.id)}
                        >
                          ⧉
                        </button>
                        {snapshot.voyages.length > 1 && (
                          <button
                            type="button"
                            className="tiny-icon-btn danger"
                            title="Delete voyage"
                            onClick={() => void app.deleteVoyage(v.id)}
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="panel-section">
              <div className="section-head">
                <h3>Jump to Panama · CR · CO</h3>
              </div>
              <div className="region-grid">
                {catalog.regions.map(reg => (
                  <button
                    key={reg.id}
                    type="button"
                    className="region-btn"
                    title={reg.note}
                    onClick={() => setFlyTo({ id: Date.now(), center: reg.center, zoom: reg.zoom })}
                  >
                    <span>{reg.name}</span>
                    <small className={`coast-tag coast-${reg.coast.toLowerCase()}`}>{reg.coast}</small>
                  </button>
                ))}
              </div>
            </section>

            <section className="panel-section">
              <div className="section-head">
                <h3>Chart Layers</h3>
              </div>
              <div className="segmented-3">
                {(["satellite", "ocean", "osm"] as ChartBaseLayer[]).map(mode => (
                  <button
                    key={mode}
                    type="button"
                    className={activeState.display.baseLayer === mode ? "active" : ""}
                    onClick={() => updateDisplay({ baseLayer: mode }, `Switch base chart to ${mode}`)}
                  >
                    {mode === "satellite" ? "Hybrid Sat" : mode === "ocean" ? "Bathymetry" : "Coastal OSM"}
                  </button>
                ))}
              </div>

              {activeState.display.baseLayer === "satellite" && (
                <label className="slider-row">
                  <span>
                    Satellite / Bathymetry Blend <b>{Math.round(activeState.display.satelliteBlend * 100)}%</b>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={activeState.display.satelliteBlend}
                    onChange={e => updateDisplay({ satelliteBlend: Number(e.target.value) }, "Adjust satellite blend")}
                  />
                </label>
              )}

              <div className="toggle-stack">
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={activeState.display.showSeamarks}
                    onChange={e => updateDisplay({ showSeamarks: e.target.checked }, "Toggle OpenSeaMap seamarks")}
                  />
                  <span>OpenSeaMap Buoys &amp; Lights</span>
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={activeState.display.showOceanContours}
                    onChange={e => updateDisplay({ showOceanContours: e.target.checked }, "Toggle ocean contours")}
                  />
                  <span>Ocean Bathymetry Contours</span>
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={activeState.display.showCoralBenthic}
                    onChange={e => updateDisplay({ showCoralBenthic: e.target.checked }, "Toggle Allen Coral Atlas benthic reef/sand map")}
                  />
                  <span>Reef &amp; Sand Benthic (Coral Atlas 5m)</span>
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={activeState.display.showLaunches}
                    onChange={e => updateDisplay({ showLaunches: e.target.checked }, "Toggle Panama boat launches")}
                  />
                  <span>Boat Launches &amp; Ramps (R)</span>
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={activeState.display.showAnchorages}
                    onChange={e => updateDisplay({ showAnchorages: e.target.checked }, "Toggle Panama anchorages")}
                  />
                  <span>Anchorages (⚓) &amp; Marinas (M)</span>
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={activeState.display.showLegLabels}
                    onChange={e => updateDisplay({ showLegLabels: e.target.checked }, "Toggle leg callouts")}
                  />
                  <span>On-Map NM &amp; Bearing Callouts</span>
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={activeState.display.showWindOverlay}
                    onChange={e => updateDisplay({ showWindOverlay: e.target.checked }, "Toggle live wind vectors")}
                  />
                  <span>Live Wind Vectors (kn)</span>
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={activeState.display.showCurrentOverlay}
                    onChange={e => updateDisplay({ showCurrentOverlay: e.target.checked }, "Toggle live ocean currents")}
                  />
                  <span>Live Ocean Currents (Set &amp; Drift)</span>
                </label>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={activeState.display.showSwellOverlay}
                    onChange={e => updateDisplay({ showSwellOverlay: e.target.checked }, "Toggle live primary swell")}
                  />
                  <span>Live Primary Swell (m &amp; period)</span>
                </label>
              </div>

              <div className="segmented-2">
                <button
                  type="button"
                  className={activeState.display.bearingMode === "magnetic" ? "active" : ""}
                  onClick={() => updateDisplay({ bearingMode: "magnetic" }, "Show magnetic bearings")}
                >
                  Magnetic (°M)
                </button>
                <button
                  type="button"
                  className={activeState.display.bearingMode === "true" ? "active" : ""}
                  onClick={() => updateDisplay({ bearingMode: "true" }, "Show true bearings")}
                >
                  True (°T)
                </button>
              </div>
            </section>

            <section className="panel-section">
              <div className="section-head">
                <h3>Starter Templates</h3>
              </div>
              <div className="starter-list">
                {STARTER_VOYAGES.map(tpl => (
                  <button
                    key={tpl.id}
                    type="button"
                    className="starter-btn"
                    onClick={async () => {
                      await app.createVoyage(tpl.name, tpl.state, `Load template: ${tpl.name}`);
                      setFitTrigger(n => n + 1);
                    }}
                  >
                    <strong>{tpl.name}</strong>
                    <small>{tpl.subtitle}</small>
                  </button>
                ))}
              </div>
            </section>
            </div>
            )}
          </aside>
        )}

        {/* CENTER: FULL-BLEED WEBG2 CHART VIEWPORT */}
        <main className="viewport-stage">
          {!focusMode && (
            <>
              <button
                type="button"
                className="rail-toggle rail-toggle-left"
                onClick={() => setLeftOpen(v => !v)}
                title={leftOpen ? "Hide left panel" : "Show left panel"}
              >
                {leftOpen ? "◀" : "▶"}
              </button>
              <button
                type="button"
                className="rail-toggle rail-toggle-right"
                onClick={() => setRightOpen(v => !v)}
                title={rightOpen ? "Hide right panel" : "Show right panel"}
              >
                {rightOpen ? "▶" : "◀"}
              </button>
            </>
          )}

          <ChartViewport
            waypoints={activeState.waypoints}
            hazards={activeState.hazards}
            allSpots={allSpots}
            spotReviews={spotReviews}
            display={activeState.display}
            cruiseKnots={activeState.vessel.cruiseKnots}
            fuelLph={activeState.vessel.fuelLph}
            tool={tool}
            selectedWaypointId={selectedWpId}
            flyTo={flyTo}
            fitTrigger={fitTrigger}
            scanTrigger={scanTrigger}
            previewProposal={previewProposal}
            onCommitPreviewProposal={() => {
              if (previewProposal) void handleCommitAiRoute(previewProposal, false);
            }}
            onDismissPreviewProposal={() => setPreviewProposal(null)}
            onToolChange={setTool}
            onToggleDisplay={updateDisplay}
            onAddWaypoint={handleAddWaypoint}
            onSetStartWaypoint={handleSetStartWaypoint}
            onMoveWaypoint={handleMoveWaypoint}
            onInsertWaypoint={handleInsertWaypoint}
            onSelectWaypoint={setSelectedWpId}
            onAddHazard={handleAddHazard}
            onDeleteHazard={handleDeleteHazard}
            onPickSpotCoord={(lat, lon) => setPendingSpotCoord({ lat, lon })}
            onSaveDiscoveredSpot={spot => void handleSaveCustomSpot(spot)}
            onDeleteCustomSpot={id => void handleDeleteCustomSpot(id)}
            onSetSpotReview={(spotId, status, note) => void handleSetSpotReview(spotId, status, note)}
            onClearSpotReview={spotId => void handleClearSpotReview(spotId)}
            onDiscoveredSpots={(spots, text) => {
              setDiscoveredSpots(spots);
              setStatusMsg(text);
              if (spots.length > 0) {
                setLeftOpen(true);
                setLeftTab("spots");
                setSpotFilter("osm");
              }
            }}
            onDropFiles={files => void handleImportFiles(files)}
          />
        </main>

        {/* RIGHT RAIL: ROUTE TELEMETRY, WAYPOINTS, VESSEL, WEATHER, REVISIONS */}
        {showRight && (
          <aside className="rail rail-right" aria-label="Route Inspector and Telemetry">
            {/* Summary KPI Strip */}
            <div className="kpi-strip">
              <div>
                <span>TOTAL DIST</span>
                <b data-testid="total-nm">{summary.totalNm.toFixed(1)} NM</b>
              </div>
              <div>
                <span>EST TIME</span>
                <b>{formatDurationHours(summary.totalHours)}</b>
              </div>
              <div>
                <span>FUEL EST</span>
                <b>{activeState.vessel.fuelLph > 0 ? `${Math.round(summary.totalFuelLiters)} L` : "Sail"}</b>
              </div>
            </div>

            <div className="rail-tabs rail-tabs-4" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "route"}
                className={rightTab === "route" ? "active" : ""}
                onClick={() => setRightTab("route")}
              >
                Route ({activeState.waypoints.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "ai"}
                className={`tab-ai${rightTab === "ai" ? " active" : ""}`}
                onClick={() => setRightTab("ai")}
              >
                ✦ AI
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "vessel"}
                className={rightTab === "vessel" ? "active" : ""}
                onClick={() => setRightTab("vessel")}
              >
                Vessel
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === "history"}
                className={rightTab === "history" ? "active" : ""}
                onClick={() => setRightTab("history")}
              >
                Custody ({activeVoyage?.revisions.length ?? 0})
              </button>
            </div>

            {rightTab === "route" && (
              <div className="rail-scroll">
                <section className="panel-section">
                  <div className="section-head">
                    <h3>Waypoints &amp; Legs</h3>
                    <div className="btn-row">
                      <button
                        type="button"
                        className="compact-btn"
                        disabled={activeState.waypoints.length < 2}
                        onClick={handleReverseRoute}
                        title="Reverse route order"
                      >
                        ⇄ Flip
                      </button>
                      <button
                        type="button"
                        className="compact-btn danger"
                        disabled={activeState.waypoints.length === 0}
                        onClick={handleClearRoute}
                        title="Clear all waypoints"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  {activeState.waypoints.length === 0 ? (
                    <div className="empty-box">
                      No waypoints yet. Keep <strong>+ Plot Route</strong> active and click anywhere on the chart to
                      start charting.
                    </div>
                  ) : (
                    <ol className="waypoint-list">
                      {activeState.waypoints.map((wp, idx) => {
                        const incomingLeg = idx > 0 ? summary.legs[idx - 1] : null;
                        const isSelected = wp.id === selectedWpId;
                        return (
                          <li key={wp.id} className={`wp-card${isSelected ? " selected" : ""}`}>
                            {incomingLeg && (
                              <div className="leg-connector">
                                <span>Leg {idx}:</span>
                                <b>{incomingLeg.distanceNm.toFixed(2)} NM</b>
                                <span>·</span>
                                <b>
                                  {activeState.display.bearingMode === "magnetic"
                                    ? `${formatBearing(incomingLeg.bearingMagDeg)}M`
                                    : `${formatBearing(incomingLeg.bearingTrueDeg)}T`}
                                </b>
                                <span>·</span>
                                <span>{formatDurationHours(incomingLeg.eteHours)}</span>
                              </div>
                            )}
                            <div className="wp-row" onClick={() => setSelectedWpId(wp.id)}>
                              <span
                                className={`wp-num ${idx === 0 ? "start" : idx === activeState.waypoints.length - 1 ? "end" : "mid"}`}
                              >
                                {idx + 1}
                              </span>
                              <div className="wp-main">
                                <input
                                  type="text"
                                  className="wp-name-input"
                                  value={wp.name}
                                  aria-label={`Waypoint ${idx + 1} name`}
                                  onChange={e => {
                                    const val = e.target.value;
                                    const waypoints = activeState.waypoints.map(w =>
                                      w.id === wp.id ? { ...w, name: val } : w,
                                    );
                                    void commitNextState({ ...activeState, waypoints }, `Rename waypoint ${idx + 1}`);
                                  }}
                                />
                                <div className="wp-coords">
                                  {formatDdm(wp.lat, "lat")} {formatDdm(wp.lon, "lon")}
                                </div>
                              </div>
                              <select
                                className="wp-kind-select"
                                value={wp.kind}
                                aria-label={`Waypoint ${idx + 1} kind`}
                                onChange={e => {
                                  const kind = e.target.value as WaypointKind;
                                  const waypoints = activeState.waypoints.map(w =>
                                    w.id === wp.id ? { ...w, kind } : w,
                                  );
                                  void commitNextState({ ...activeState, waypoints }, `Set ${wp.name} kind to ${kind}`);
                                }}
                              >
                                {WAYPOINT_KINDS.map(k => (
                                  <option key={k} value={k}>
                                    {k}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                className="tiny-icon-btn danger"
                                title="Delete waypoint"
                                onClick={e => {
                                  e.stopPropagation();
                                  handleDeleteWaypoint(wp.id);
                                }}
                              >
                                ✕
                              </button>
                            </div>
                            {wp.notes && <div className="wp-note">{wp.notes}</div>}
                          </li>
                        );
                      })}
                    </ol>
                  )}
                </section>

                <WeatherPanel
                  waypoints={activeState.waypoints}
                  legs={summary.legs}
                  onWeatherLoaded={setLiveWeather}
                />
              </div>
            )}

            {rightTab === "ai" && (
              <PelorusAiPanel
                voyageName={activeVoyage?.name ?? "Panama Voyage"}
                revisionId={activeRevision?.revisionId ?? null}
                state={activeState}
                liveWeather={liveWeather}
                extraSpots={[...customSpots, ...discoveredSpots]}
                aiEnabled={runtime.aiEnabled}
                onOpenDownloadLocal={() => setDownloadModalOpen(true)}
                spotReviews={spotReviews}
                previewProposal={previewProposal}
                onPreviewProposal={setPreviewProposal}
                onCommitRouteProposal={handleCommitAiRoute}
                onCommitHazardsProposal={handleCommitAiHazards}
                onCommitSpotsProposal={handleCommitAiSpots}
                onFlyTo={handleAiFlyTo}
              />
            )}

            {rightTab === "vessel" && (
              <div className="rail-scroll">
                <section className="panel-section">
                  <h3>Vessel Profile</h3>
                  <label className="field">
                    Vessel Name
                    <input
                      type="text"
                      value={activeState.vessel.name}
                      onChange={e =>
                        void commitNextState(
                          { ...activeState, vessel: { ...activeState.vessel, name: e.target.value || "Vessel" } },
                          "Update vessel name",
                        )
                      }
                    />
                  </label>
                  <div className="form-grid-2">
                    <label className="field">
                      Cruise Speed (kn)
                      <input
                        type="number"
                        min={1}
                        max={60}
                        step={0.5}
                        value={activeState.vessel.cruiseKnots}
                        onChange={e => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v >= 0.5 && v <= 65) {
                            void commitNextState(
                              { ...activeState, vessel: { ...activeState.vessel, cruiseKnots: v } },
                              `Set cruise speed ${v} kn`,
                            );
                          }
                        }}
                      />
                    </label>
                    <label className="field">
                      Draft (m)
                      <input
                        type="number"
                        min={0.2}
                        max={20}
                        step={0.1}
                        value={activeState.vessel.draftMeters}
                        onChange={e => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v >= 0.1 && v <= 25) {
                            void commitNextState(
                              { ...activeState, vessel: { ...activeState.vessel, draftMeters: v } },
                              `Set vessel draft ${v}m`,
                            );
                          }
                        }}
                      />
                    </label>
                  </div>
                  <label className="field">
                    Fuel Burn (L/hr — 0 for sail)
                    <input
                      type="number"
                      min={0}
                      max={500}
                      step={1}
                      value={activeState.vessel.fuelLph}
                      onChange={e => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v) && v >= 0 && v <= 1000) {
                          void commitNextState(
                            { ...activeState, vessel: { ...activeState.vessel, fuelLph: v } },
                            `Set fuel burn ${v} L/hr`,
                          );
                        }
                      }}
                    />
                  </label>
                  <label className="field">
                    Voyage Notes
                    <textarea
                      rows={4}
                      value={activeState.notes}
                      placeholder="Tide window, VHF channels, reef entry notes…"
                      onChange={e =>
                        void commitNextState({ ...activeState, notes: e.target.value }, "Update voyage notes")
                      }
                    />
                  </label>
                </section>

                <WeatherPanel
                  waypoints={activeState.waypoints}
                  legs={summary.legs}
                  onWeatherLoaded={setLiveWeather}
                />
              </div>
            )}

            {rightTab === "history" && (
              <div className="rail-scroll">
                <section className="panel-section">
                  <h3>Immutable Revisions</h3>
                  <p className="muted-hint">
                    Piton-style content-addressed custody: click any past revision to travel back without losing
                    history.
                  </p>
                  <div className="rev-list">
                    {activeVoyage &&
                      [...activeVoyage.revisions].reverse().map(rev => {
                        const isCurrent = rev.revisionId === activeVoyage.currentRevisionId;
                        return (
                          <button
                            key={rev.revisionId}
                            type="button"
                            className={`rev-item${isCurrent ? " active" : ""}`}
                            onClick={() => void app.checkoutRevision(activeVoyage.id, rev.revisionId)}
                          >
                            <div className="rev-item-top">
                              <code>{rev.revisionId}</code>
                              {isCurrent && <span className="current-pill">HEAD</span>}
                            </div>
                            <strong>{rev.summary}</strong>
                            <small>{new Date(rev.createdAt).toLocaleTimeString()}</small>
                          </button>
                        );
                      })}
                  </div>
                </section>

                <section className="panel-section">
                  <h3>Canonical Source</h3>
                  <pre className="source-preview">{activeRevision?.source ?? ""}</pre>
                </section>
              </div>
            )}
          </aside>
        )}
      </div>

      {/* ==================== 26px PITON-STYLE SAFETY TRUTH FOOTER ==================== */}
      <footer className="v2-footer">
        <div className="footer-left">
          {errorMsg ? (
            <span className="footer-error" role="alert">
              {errorMsg}
            </span>
          ) : (
            <span className="footer-status">{statusMsg}</span>
          )}
        </div>
        <div className="footer-truth">
          <span>
            advisory=<b>{PELORUS_SAFETY_TRUTH.navigation_advisory}</b>
          </span>
          <span>
            official_ecdis=<b>{String(PELORUS_SAFETY_TRUTH.official_ecdis)}</b>
          </span>
          <span>
            autopilot=<b>{String(PELORUS_SAFETY_TRUTH.autopilot_actuation)}</b>
          </span>
        </div>
      </footer>

      <OfflineCacheModal
        open={cacheModalOpen}
        voyageName={activeVoyage?.name ?? "Panama Route"}
        waypoints={activeState.waypoints}
        onClose={() => setCacheModalOpen(false)}
        onCacheUpdated={refreshCacheStats}
      />

      <AddSpotModal
        coord={pendingSpotCoord}
        onClose={() => setPendingSpotCoord(null)}
        onSave={spot => void handleSaveCustomSpot(spot)}
      />

      <DownloadLocalModal
        open={downloadModalOpen}
        runtime={runtime}
        catalog={catalog}
        syncing={catalogSyncing}
        syncError={catalogSyncError}
        onClose={() => setDownloadModalOpen(false)}
        onSyncNow={handleSyncCatalog}
        onExportCustody={() => void handleExport("custody")}
        onExportGpx={() => void handleExport("gpx")}
      />
    </div>
  );
}
