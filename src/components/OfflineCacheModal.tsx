import { useEffect, useMemo, useRef, useState } from "react";
import type { RouteWaypoint } from "../chart/source";
import {
  downloadCorridorTiles,
  enumerateRouteCorridorTiles,
  TILE_SOURCES,
  type CorridorDownloadProgress,
  type TileSourceId,
} from "../chart/tileCache";
import { clearTileCache, getTileCacheStats, type TileCacheStats } from "../storage/blobStore";

export interface OfflineCacheModalProps {
  readonly open: boolean;
  readonly voyageName: string;
  readonly waypoints: readonly RouteWaypoint[];
  readonly onClose: () => void;
  readonly onCacheUpdated: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function OfflineCacheModal({
  open,
  voyageName,
  waypoints,
  onClose,
  onCacheUpdated,
}: OfflineCacheModalProps) {
  const [bufferNm, setBufferNm] = useState(3);
  const [maxZoom, setMaxZoom] = useState(13);
  const [selectedSources, setSelectedSources] = useState<Record<TileSourceId, boolean>>({
    satellite: true,
    ocean: true,
    "ocean-ref": true,
    "coral-benthic": false,
    seamarks: true,
    osm: false,
  });
  const [stats, setStats] = useState<TileCacheStats>({ count: 0, totalBytes: 0 });
  const [progress, setProgress] = useState<CorridorDownloadProgress | null>(null);
  const [running, setRunning] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const activeSources = useMemo(
    () => (Object.keys(selectedSources) as TileSourceId[]).filter(k => selectedSources[k]),
    [selectedSources],
  );

  const estimatedTiles = useMemo(() => {
    if (waypoints.length === 0) return 0;
    return activeSources.reduce((sum, src) => {
      const cap = Math.min(maxZoom, TILE_SOURCES[src].maxZoom);
      if (cap < 8) return sum;
      return sum + enumerateRouteCorridorTiles(waypoints, 8, cap, bufferNm, 450).length;
    }, 0);
  }, [waypoints, activeSources, maxZoom, bufferNm]);

  useEffect(() => {
    if (!open) return;
    void getTileCacheStats().then(setStats);
  }, [open]);

  if (!open) return null;

  const handleDownload = async () => {
    if (waypoints.length === 0 || activeSources.length === 0) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setRunning(true);
    setProgress(null);
    try {
      await downloadCorridorTiles({
        points: waypoints,
        sources: activeSources,
        minZoom: 8,
        maxZoom,
        bufferNm,
        signal: ctrl.signal,
        onProgress: setProgress,
      });
      const updated = await getTileCacheStats();
      setStats(updated);
      onCacheUpdated();
    } finally {
      setRunning(false);
      abortRef.current = null;
    }
  };

  const handleClear = async () => {
    await clearTileCache();
    setStats({ count: 0, totalBytes: 0 });
    setProgress(null);
    onCacheUpdated();
  };

  const pct = progress && progress.total > 0 ? Math.round((progress.completed / progress.total) * 100) : 0;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Offline Chart Cache">
      <div className="modal-card">
        <div className="modal-head">
          <h2>Offline Route Corridor Cache</h2>
          <button type="button" className="icon-btn" onClick={onClose} disabled={running}>
            ✕
          </button>
        </div>

        <p className="muted-hint">
          Downloads free chart &amp; satellite tiles along <strong>{voyageName}</strong> directly into browser IndexedDB
          storage. Every tile you pan over is also auto-cached for offline use.
        </p>

        <div className="cache-stat-strip">
          <div>
            <span>Cached tiles on device</span>
            <b>{stats.count.toLocaleString()} tiles</b>
          </div>
          <div>
            <span>Storage used</span>
            <b>{formatBytes(stats.totalBytes)}</b>
          </div>
        </div>

        <div className="form-grid-2">
          <label>
            Corridor Buffer
            <select value={bufferNm} onChange={e => setBufferNm(Number(e.target.value))} disabled={running}>
              <option value={2}>2 NM (tight)</option>
              <option value={3}>3 NM (recommended)</option>
              <option value={6}>6 NM (wide coastal)</option>
            </select>
          </label>
          <label>
            Detail Zoom (Z8–Z{maxZoom})
            <select value={maxZoom} onChange={e => setMaxZoom(Number(e.target.value))} disabled={running}>
              <option value={12}>Z12 — Coastal passage</option>
              <option value={13}>Z13 — Harbor &amp; reef approaches</option>
              <option value={14}>Z14 — High-res coral spotting</option>
            </select>
          </label>
        </div>

        <div className="layer-checks">
          {(Object.keys(TILE_SOURCES) as TileSourceId[]).map(id => (
            <label key={id} className="check-row">
              <input
                type="checkbox"
                checked={selectedSources[id]}
                disabled={running}
                onChange={e => setSelectedSources(prev => ({ ...prev, [id]: e.target.checked }))}
              />
              <span>{TILE_SOURCES[id].label}</span>
            </label>
          ))}
        </div>

        <div className="estimate-row">
          Estimated corridor tiles: <b>{estimatedTiles.toLocaleString()}</b> (~{Math.max(1, Math.round(estimatedTiles * 0.025))} MB)
        </div>

        {progress && (
          <div className="progress-box">
            <div className="progress-bar">
              <div className="progress-fill" style={{ width: `${pct}%` }} />
            </div>
            <div className="progress-meta">
              {progress.completed} / {progress.total} ({pct}%) · {formatBytes(progress.bytesDownloaded)} new ·{" "}
              {progress.cachedHits} already cached
              {progress.failed > 0 ? ` · ${progress.failed} unavailable` : ""}
            </div>
          </div>
        )}

        <div className="modal-actions">
          <button type="button" className="danger-btn" onClick={handleClear} disabled={running || stats.count === 0}>
            Clear Cache
          </button>
          <div className="modal-actions-right">
            {running ? (
              <button type="button" onClick={() => abortRef.current?.abort()}>
                Cancel
              </button>
            ) : (
              <button type="button" onClick={onClose}>
                Close
              </button>
            )}
            <button
              type="button"
              className="primary-btn"
              disabled={running || waypoints.length === 0 || activeSources.length === 0}
              onClick={handleDownload}
            >
              {running ? `Caching ${pct}%…` : "Cache Corridor Offline"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
