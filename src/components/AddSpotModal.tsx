import { useState } from "react";
import type { LaunchSurface, PanamaSpot, SpotCategory, TideWindow } from "../chart/panama";
import { formatCoordDdm, makeId, type LatLon } from "../domain";

export interface AddSpotModalProps {
  readonly coord: LatLon | null;
  readonly onClose: () => void;
  readonly onSave: (spot: PanamaSpot) => void;
}

export default function AddSpotModal({ coord, onClose, onSave }: AddSpotModalProps) {
  const [name, setName] = useState("");
  const [category, setCategory] = useState<SpotCategory>("anchorage");
  const [region, setRegion] = useState("San Blas");
  const [depthHint, setDepthHint] = useState("4–7m sand");
  const [launchSurface, setLaunchSurface] = useState<LaunchSurface>("beach-launch");
  const [tideWindow, setTideWindow] = useState<TideWindow>("mid-to-high");
  const [holding, setHolding] = useState("Sand (good)");
  const [notes, setNotes] = useState("");

  if (!coord) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim() || (category === "launch" ? "Custom Boat Launch" : "Custom Anchorage");
    const coast: PanamaSpot["coast"] = coord.lat >= 9.05 ? "Caribbean" : "Pacific";
    onSave({
      id: makeId("spot"),
      name: cleanName.slice(0, 80),
      region: region.trim().slice(0, 40) || "Custom",
      coast,
      category,
      source: "user",
      lat: Number(coord.lat.toFixed(6)),
      lon: Number(coord.lon.toFixed(6)),
      depthHint: depthHint.trim().slice(0, 60) || "Verify depth visually",
      notes: notes.trim().slice(0, 300) || "User-pinned spot from satellite scouting.",
      ...(category === "launch" ? { launchSurface, tideWindow } : {}),
      ...(category === "anchorage" ? { holding } : {}),
    });
    setName("");
    setNotes("");
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Save Custom Spot">
      <form className="modal-card" onSubmit={handleSubmit}>
        <div className="modal-head">
          <h2>Save Custom Anchorage / Boat Launch</h2>
          <button type="button" className="icon-btn" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="estimate-row">
          Pin coordinates: <b>{formatCoordDdm(coord)}</b> ({coord.lat.toFixed(5)}, {coord.lon.toFixed(5)})
        </div>

        <div className="segmented-3">
          {(["anchorage", "launch", "marina"] as SpotCategory[]).map(cat => (
            <button
              key={cat}
              type="button"
              className={category === cat ? "active" : ""}
              onClick={() => {
                setCategory(cat);
                if (cat === "launch") setDepthHint("1–3m beach/ramp");
                else if (cat === "anchorage") setDepthHint("4–8m sand");
                else setDepthHint("4–6m slip");
              }}
            >
              {cat === "anchorage" ? "⚓ Anchorage" : cat === "launch" ? "R Boat Launch" : "M Marina"}
            </button>
          ))}
        </div>

        <label className="field">
          Spot Name
          <input
            type="text"
            autoFocus
            required
            value={name}
            placeholder={category === "launch" ? "e.g., Playa Cambutal Beach Launch" : "e.g., Pelican Cay Sand Pool"}
            onChange={e => setName(e.target.value)}
          />
        </label>

        <div className="form-grid-2">
          <label className="field">
            Region
            <input type="text" value={region} onChange={e => setRegion(e.target.value)} />
          </label>
          <label className="field">
            Depth / Bottom Hint
            <input type="text" value={depthHint} onChange={e => setDepthHint(e.target.value)} />
          </label>
        </div>

        {category === "launch" ? (
          <div className="form-grid-2">
            <label className="field">
              Launch Surface
              <select value={launchSurface} onChange={e => setLaunchSurface(e.target.value as LaunchSurface)}>
                <option value="concrete-ramp">Concrete Ramp</option>
                <option value="marina-ramp">Marina Ramp</option>
                <option value="river-ramp">River / Estuary Ramp</option>
                <option value="beach-launch">Beach Launch (4x4 / Panga)</option>
              </select>
            </label>
            <label className="field">
              Tide Window
              <select value={tideWindow} onChange={e => setTideWindow(e.target.value as TideWindow)}>
                <option value="all-tides">All Tides</option>
                <option value="mid-to-high">Mid to High Tide</option>
                <option value="high-only">High Tide Only</option>
              </select>
            </label>
          </div>
        ) : category === "anchorage" ? (
          <label className="field">
            Holding &amp; Shelter
            <input type="text" value={holding} onChange={e => setHolding(e.target.value)} />
          </label>
        ) : null}

        <label className="field">
          Notes (entry pass, coral heads, parking, 4x4, fees)
          <textarea
            rows={3}
            value={notes}
            placeholder="Reef entrance bearing, surf conditions, sand patch behind outer reef…"
            onChange={e => setNotes(e.target.value)}
          />
        </label>

        <div className="modal-actions">
          <small className="muted-hint">Saved locally in IndexedDB (offline-ready + GPX exportable).</small>
          <div className="modal-actions-right">
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary-btn">
              Save Spot
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
