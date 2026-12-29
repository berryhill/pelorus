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
  - **Legitimacy Tiers, Grounded Sources & Field Logbook:** Every spot displays an honest evidence badge (**`★ Field-Verified`**, **`L1 · Verified`** multi-source OSM facility / official website + satellite, **`L2 · Sat-Checked`** Esri World Imagery z15/z16, **`L3 · Live Scan / Candidate`** auto-detected OSM or Coral Atlas leads, or **`⚠ Flagged`**), clickable direct provenance links (137 exact OpenStreetMap `node`/`way`/`relation` references + 15 live-checked official marina URLs), universal coordinate cross-check links (**NoForeignland**, **Google Maps**, **OpenSeaMap**, **Windy**), trust-tier filtering, and 1-click browser-local **`✓ Verify` / `⚠ Flag`** mariner logbook notes persisted in IndexedDB and exported to GPX.
  - Searchable region-filtered left-rail directory + 21 quick-jump region buttons, 1-click **`⌖ Scan Area`** live scanner combining OpenStreetMap/OpenSeaMap Overpass + **Allen Coral Atlas 5m WFS sheltered lagoon sand pockets**, **`+ Spot` (`S`)** custom user-pinned spots saved in IndexedDB, **Import GPX Pack / Export My Spots**, and 1-click **Start Here** / **+ Add Stop** routing.
- **Interoperability:** Click-to-plot, drag waypoints, split legs with midpoint `+` handles, drag-and-drop import (`.gpx`, `.geojson`, `.kml`, custody `.json`), and 1-click export to **GPX 1.1**, **Float Plan CSV**, **Google Earth KML**, and **GeoJSON**.

```text
navigation_advisory = visual_verification_required
official_ecdis = false
autopilot_actuation = false
```

## Architecture: Hosted Web + Local Offline

Pelorus runs in two complementary modes from a single codebase:

1. **Hosted Web Mode (`hosted-web` on Kubernetes)** — Surf the live shared catalog (428+ verified boat launches, marinas & anchorages) right in your browser with **zero user accounts, zero login, and zero server-side user storage**. Routes and custom spots live ephemerally in `sessionStorage` and can be exported anytime as `.gpx` or `.pelorus-custody.json`.
2. **Downloaded Local Mode (`local`)** — Clone and run Pelorus on your own machine (`./launch-pelorus.sh` or `pnpm dev`). Your local install **automatically pulls fresh verified data** from the hosted catalog feed (`/api/catalog/v1/bundle.json`, cached with `ETag` + IndexedDB) while keeping **all your voyages, immutable custody history, custom spots, offline chart tiles, and Pelorus AI (Ollama / `agy` / BYO API) 100% local**.

### Open Data Feeds & MongoDB Persistence

In Kubernetes, the shared catalog (`spots`, `regions`, `starter_voyages`) is backed by a dedicated `pelorus` MongoDB database (`PELORUS_MONGO_URI`), auto-seeded non-destructively from Git on boot so live catalog updates persist across restarts and redeployments without rebuilding the image.

- `GET /api/runtime` — Announces runtime mode (`hosted-web` vs. `local`), storage backend (`mongodb` vs. `memory`), and catalog digest
- `GET /api/catalog/v1/bundle.json` — CORS-enabled, ETag-cached canonical catalog (`pelorus-catalog/v1`)
- `GET /api/catalog/v1/spots.geojson` — Standard GeoJSON FeatureCollection of all verified spots
- `POST /api/catalog/v1/spots` / `DELETE /api/catalog/v1/spots/:id` / `POST /api/catalog/v1/refresh` — Bearer-token (`PELORUS_ADMIN_TOKEN`) authenticated live catalog ingestion & refresh
- `GET /healthz` — Kubernetes liveness & readiness probe (verifies MongoDB connectivity)

## Quickstart (Local Mode)

```bash
pnpm install
pnpm dev
```

Open `http://127.0.0.1:5175`. Override the upstream data server with `PELORUS_UPSTREAM_CATALOG_URL` (or edit it inside the **Data Sync** modal).

## Production Build & Kubernetes Deployment

```bash
pnpm verify          # typecheck, unit tests, SPA build & production server bundle
pnpm start:prod      # serves hosted-web mode on http://0.0.0.0:8080
```

Deploy to Kubernetes with Helm (`./helm`):

```bash
helm upgrade --install pelorus ./helm -f ./helm/values.yaml
```

Set `ingress.host` and `env.PELORUS_PUBLIC_URL` in `helm/values.yaml` when binding a custom domain.
