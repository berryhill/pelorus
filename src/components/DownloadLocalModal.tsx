import { useState } from "react";
import {
  getConfiguredCatalogUrl,
  setConfiguredCatalogUrl,
  type PelorusRuntimeInfo,
  type SyncedCatalogState,
} from "../runtimeMode";

export interface DownloadLocalModalProps {
  readonly open: boolean;
  readonly runtime: PelorusRuntimeInfo;
  readonly catalog: SyncedCatalogState;
  readonly syncing: boolean;
  readonly syncError: string | null;
  readonly onClose: () => void;
  readonly onSyncNow: (url: string) => Promise<void>;
  readonly onExportCustody: () => void;
  readonly onExportGpx: () => void;
}

export default function DownloadLocalModal({
  open,
  runtime,
  catalog,
  syncing,
  syncError,
  onClose,
  onSyncNow,
  onExportCustody,
  onExportGpx,
}: DownloadLocalModalProps) {
  const [catalogUrl, setCatalogUrl] = useState(() => getConfiguredCatalogUrl(runtime));
  const [copied, setCopied] = useState<string | null>(null);

  if (!open) return null;

  const publicOrigin =
    typeof window !== "undefined" && runtime.mode === "hosted-web"
      ? window.location.origin
      : runtime.upstreamCatalogUrl.replace(/\/api\/catalog\/v1\/bundle\.json$/, "");

  const installCmd = `git clone ${runtime.repoUrl}.git && cd pelorus && PELORUS_UPSTREAM_CATALOG_URL="${publicOrigin}/api/catalog/v1/bundle.json" ./launch-pelorus.sh`;
  const bundleUrl = `${publicOrigin}/api/catalog/v1/bundle.json`;
  const geojsonUrl = `${publicOrigin}/api/catalog/v1/spots.geojson`;

  const copyText = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setCopied(null);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Download Local Pelorus and Data Sync">
      <div className="modal-card modal-wide">
        <div className="modal-head">
          <h2>
            {runtime.mode === "hosted-web"
              ? "Download Pelorus Local · Keep Your Data Private"
              : "Pelorus Local · Server Catalog Sync"}
          </h2>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </div>

        {runtime.mode === "hosted-web" ? (
          <>
            <p className="muted-hint">
              <strong>Hosted Web Mode is session-only (no accounts, no login, zero user data stored on our server).</strong>{" "}
              Your routes live only in this browser tab until you export them. Download Pelorus locally to persist
              voyages, secret anchorages, offline satellite/reef tiles, and BYO Pelorus AI on your own device while
              automatically pulling fresh verified ramps &amp; anchorages from this server.
            </p>

            <div className="cache-stat-strip">
              <div>
                <span>Live Server Catalog</span>
                <b>{catalog.spots.length} spots · {catalog.regions.length} regions</b>
              </div>
              <div>
                <span>Web Session Storage</span>
                <b>Session-Only (No Account)</b>
              </div>
            </div>

            <div className="handoff-box">
              <div className="handoff-head">
                <strong>1. Take Your Current Web Session With You</strong>
              </div>
              <div className="handoff-btns">
                <button type="button" className="compact-btn primary" onClick={onExportCustody}>
                  Export Session Custody (.json)
                </button>
                <button type="button" className="compact-btn accent" onClick={onExportGpx}>
                  Export Route (.gpx)
                </button>
              </div>
            </div>

            <div className="handoff-box">
              <div className="handoff-head">
                <strong>2. Run Pelorus Locally (Syncs This Server's Data Automatically)</strong>
                <button type="button" className="compact-btn" onClick={() => void copyText("cmd", installCmd)}>
                  {copied === "cmd" ? "Copied ✓" : "Copy"}
                </button>
              </div>
              <pre className="cmd-block">{installCmd}</pre>
              <small className="muted-hint">
                Requires Node 22 + pnpm 11. Drop your exported <code>.pelorus-custody.json</code> onto the local chart
                to continue right where you left off—offline, with local Ollama / Antigravity AI.
              </small>
            </div>
          </>
        ) : (
          <>
            <p className="muted-hint">
              Running in <strong>Local Mode</strong>: your voyages, custom spots, and cached chart tiles stay 100% on
              this device in IndexedDB. Sync below to pull the latest verified launches, marinas, and anchorages from
              the hosted Pelorus server.
            </p>

            <div className="cache-stat-strip">
              <div>
                <span>Active Catalog</span>
                <b>
                  {catalog.spots.length} spots ({catalog.source})
                </b>
              </div>
              <div>
                <span>Catalog Revision</span>
                <b>{catalog.sha256.slice(0, 12)}</b>
              </div>
            </div>

            <label className="field">
              Upstream Pelorus Catalog Feed URL
              <input
                type="url"
                value={catalogUrl}
                onChange={e => setCatalogUrl(e.target.value)}
                placeholder="https://.../api/catalog/v1/bundle.json"
              />
            </label>

            {syncError && (
              <div className="inline-error" role="alert">
                {syncError}
              </div>
            )}

            <div className="handoff-btns">
              <button
                type="button"
                className="primary-btn"
                disabled={syncing}
                onClick={async () => {
                  setConfiguredCatalogUrl(catalogUrl);
                  await onSyncNow(catalogUrl);
                }}
              >
                {syncing ? "Syncing…" : "↻ Sync Latest Server Catalog"}
              </button>
            </div>
          </>
        )}

        <div className="handoff-box">
          <div className="handoff-head">
            <strong>Open Read-Only Data Feeds (No Auth Required)</strong>
          </div>
          <div className="feed-links">
            <div>
              <code>{bundleUrl}</code>
              <button type="button" className="tiny-icon-btn" onClick={() => void copyText("json", bundleUrl)}>
                {copied === "json" ? "✓" : "Copy"}
              </button>
            </div>
            <div>
              <code>{geojsonUrl}</code>
              <button type="button" className="tiny-icon-btn" onClick={() => void copyText("geo", geojsonUrl)}>
                {copied === "geo" ? "✓" : "Copy"}
              </button>
            </div>
          </div>
        </div>

        <div className="modal-actions">
          <a href={runtime.repoUrl} target="_blank" rel="noreferrer" className="repo-link">
            github.com/berryhill/pelorus ↗
          </a>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
