# Pelorus — Free Browser-Local Panama Nautical Chart & Route Workbench

Pelorus is a fast, 100% free, browser-local nautical chart and route-planning workbench tailored for Panama, built with **Piton's** architecture as its blueprint:

- **Browser-local TypeScript + React 19 + Vite 7 + MapLibre GL JS (WebGL2)** — zero subscriptions, zero API keys, zero backend required.
- **Piton-style immutable custody (`browser-typescript/v1`):** Every route edit commits a content-addressed `VoyageRevision` (`rev-<sha256>`) through a single transactional CAS `VoyageApplication` boundary with instant Undo/Redo revision travel and SHA-256 verified portable custody packets (`pelorus-custody/v1`).
- **Content-addressed IndexedDB offline tile store:** Every tile you pan over—plus 1-click **Offline Route Corridor Caching**—is stored in IndexedDB and served via a custom `pelorus-tile://` MapLibre protocol so Satellite, Ocean Bathymetry, and OpenSeaMap charts work offline.
- **100% free live chart & weather stack:**
  - Esri World Imagery (high-res satellite for coral reef spotting)
  - Esri Ocean Bathymetry + Depth Contours
  - **Allen Coral Atlas 5m Reef & Sand Benthic Overlay** (toggleable `Reef/Sand` HUD chip & IndexedDB offline-cacheable WMS layer showing Sand vs. Coral/Algae vs. Seagrass)
  - OpenSeaMap Seamarks (buoys, lights, Canal approaches)
  - **Live On-Chart Wind, Ocean Current & Swell Overlays (Open-Meteo + Copernicus CMEMS, zero API key):** Batched water-filtered directional vector arrows across Panama (Wind `kn`, Current set & drift `kn`, Primary Swell `m @ s`), a **48h hourly forecast time scrubber**, per-leg favorable/adverse current drift calculations, and a **36h MSL Tide Sparkline**.
- **Pelorus AI Copilot (`✦ Pelorus AI`, hotkey `A`):** Piton-style multi-harness navigator supporting **Antigravity (`agy`)**, **Local Ollama (100% free & offline)**, and **Direct OpenAI-compatible APIs**. Receives a frozen snapshot of your active route, proximity-ranked launches, marinas & anchorages across Panama, Costa Rica & Colombia, and live marine weather, and proposes water-safe routes as an **amber ghost preview on the chart** before human-approved immutable commit.
- **428 Satellite- & Benthic-Verified Launches, Marinas & Anchorages across Panama, Costa Rica & Colombia (86 boat ramps/launches, 29 marinas, 313 anchorages) + Live OSM & Coral Atlas Sand-Pocket Discovery:**
  - **Panama (328):** San Blas (80), Las Perlas (43), Bocas del Toro (39), Coiba & Veraguas (34), Boca Chica & Gulf of Chiriquí (26), Portobelo & Costa Arriba (20), Panama City / Taboga (19), Azuero & Parita (18), Escudo & Costa Abajo (15), Riviera / Chame (13), Panama Canal & Lakes (12), and Darién & Piñas Bay (9).
  - **Costa Rica (51):** Guanacaste (17), Osa & Golfo Dulce (13), Central Pacific & Nicoya (11), and Caribbean (10).
  - **Colombia (49):** Cartagena, Rosario & San Bernardo (16), Santa Marta, Tayrona & La Guajira (12), Pacific Chocó (9), Capurganá & Urabá (6), and San Andrés & Providencia (6).
  - Searchable region-filtered left-rail directory + 21 quick-jump region buttons, 1-click **`⌖ Scan Area`** live scanner combining OpenStreetMap/OpenSeaMap Overpass + **Allen Coral Atlas 5m WFS sheltered lagoon sand pockets**, **`+ Spot` (`S`)** custom user-pinned spots saved in IndexedDB, **Import GPX Pack / Export My Spots**, and 1-click **Start Here** / **+ Add Stop** routing.
- **Interoperability:** Click-to-plot, drag waypoints, split legs with midpoint `+` handles, drag-and-drop import (`.gpx`, `.geojson`, `.kml`, custody `.json`), and 1-click export to **GPX 1.1**, **Float Plan CSV**, **Google Earth KML**, and **GeoJSON**.

```text
navigation_advisory = visual_verification_required
official_ecdis = false
autopilot_actuation = false
```

## Quickstart

```bash
pnpm install
pnpm dev
```

Open `http://127.0.0.1:5175`.

## Verification

```bash
pnpm verify
```
