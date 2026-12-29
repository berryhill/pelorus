# Pelorus — Free Browser-Local Panama Nautical Chart & Route Workbench

Pelorus is a fast, 100% free, browser-local nautical chart and route-planning workbench tailored for Panama, built with **Piton's** architecture as its blueprint:

- **Browser-local TypeScript + React 19 + Vite 7 + MapLibre GL JS (WebGL2)** — zero subscriptions, zero API keys, zero backend required.
- **Piton-style immutable custody (`browser-typescript/v1`):** Every route edit commits a content-addressed `VoyageRevision` (`rev-<sha256>`) through a single transactional CAS `VoyageApplication` boundary with instant Undo/Redo revision travel and SHA-256 verified portable custody packets (`pelorus-custody/v1`).
- **Content-addressed IndexedDB offline tile store:** Every tile you pan over—plus 1-click **Offline Route Corridor Caching**—is stored in IndexedDB and served via a custom `pelorus-tile://` MapLibre protocol so Satellite, Ocean Bathymetry, and OpenSeaMap charts work offline.
- **100% free live chart & weather stack:**
  - Esri World Imagery (high-res satellite for coral reef spotting)
  - Esri Ocean Bathymetry + Depth Contours
  - OpenSeaMap Seamarks (buoys, lights, Canal approaches)
  - Open-Meteo Marine & Wind API (live swell height, period, wind & gusts along every leg)
- **30+ Verified Panama Boat Launches, Ramps, Marinas & Anchorages:** Searchable left-rail directory + toggleable map pins (`R` ramps/beach launches with concrete/river/beach surface, 4x4 notes & tide window; `⚓` anchorages with holding & swell protection; `M` marinas) with 1-click **Start Here** and **+ Add Stop** routing.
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
