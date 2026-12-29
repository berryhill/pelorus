/**
 * Pelorus AI frozen-context builder and `pelorus-action/v1` structured proposal parser,
 * modeled directly after Piton's propose -> preview -> human-approved commit protocol.
 */

import { inferRegionalCoast, PANAMA_SPOTS, type PanamaSpot, type SpotCategory } from "../chart/panama";
import { resolveSpotProvenance, type SpotFieldReview } from "../chart/provenance";
import {
  DEFAULT_VESSEL_PROFILE,
  type HazardPin,
  type RouteWaypoint,
  type VesselProfile,
  type VoyageStateSpec,
  type WaypointKind,
} from "../chart/source";
import { formatCompassCardinal, type PointMarineWeather } from "../chart/weather";
import {
  computeRouteSummary,
  formatBearing,
  formatDurationHours,
  haversineDistanceNm,
  makeId,
  PELORUS_SAFETY_TRUTH,
} from "../domain";

export interface ProposeRouteAction {
  readonly action: "propose_route";
  readonly title: string;
  readonly rationale: string;
  readonly waypoints: readonly RouteWaypoint[];
  readonly hazards?: readonly HazardPin[];
  readonly vessel?: Partial<VesselProfile>;
}

export interface AddHazardsAction {
  readonly action: "add_hazards";
  readonly title: string;
  readonly rationale: string;
  readonly hazards: readonly HazardPin[];
}

export interface AddSpotsAction {
  readonly action: "add_spots";
  readonly title: string;
  readonly rationale: string;
  readonly spots: readonly PanamaSpot[];
}

export interface FlyToAction {
  readonly action: "fly_to";
  readonly title: string;
  readonly lat: number;
  readonly lon: number;
  readonly zoom: number;
}

export type PelorusAiAction = ProposeRouteAction | AddHazardsAction | AddSpotsAction | FlyToAction;

export interface ParsedAiResponse {
  readonly cleanMarkdown: string;
  readonly actions: readonly PelorusAiAction[];
}

const VALID_WP_KINDS = new Set<WaypointKind>(["waypoint", "launch", "anchorage", "marina", "reef", "fuel", "pass"]);

function finiteIn(v: unknown, min: number, max: number): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null;
}

function parseWaypoints(raw: unknown): RouteWaypoint[] {
  if (!Array.isArray(raw)) return [];
  const out: RouteWaypoint[] = [];
  raw.forEach((item, idx) => {
    if (!item || typeof item !== "object") return;
    const obj = item as Record<string, unknown>;
    const lat = finiteIn(obj.lat, -85, 85);
    const lon = finiteIn(obj.lon, -180, 180);
    if (lat === null || lon === null) return;
    const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 80) : `WP ${idx + 1}`;
    const kind: WaypointKind =
      typeof obj.kind === "string" && VALID_WP_KINDS.has(obj.kind as WaypointKind)
        ? (obj.kind as WaypointKind)
        : "waypoint";
    const notes = typeof obj.notes === "string" && obj.notes.trim() ? obj.notes.trim().slice(0, 260) : undefined;
    out.push({
      id: makeId("wp"),
      name,
      lat: Number(lat.toFixed(6)),
      lon: Number(lon.toFixed(6)),
      kind,
      ...(notes ? { notes } : {}),
    });
  });
  return out.slice(0, 80);
}

function parseHazards(raw: unknown): HazardPin[] {
  if (!Array.isArray(raw)) return [];
  const out: HazardPin[] = [];
  raw.forEach((item, idx) => {
    if (!item || typeof item !== "object") return;
    const obj = item as Record<string, unknown>;
    const lat = finiteIn(obj.lat, -85, 85);
    const lon = finiteIn(obj.lon, -180, 180);
    if (lat === null || lon === null) return;
    const label =
      typeof obj.label === "string" && obj.label.trim()
        ? obj.label.trim().slice(0, 80)
        : `Hazard ${idx + 1}`;
    const severity =
      obj.severity === "danger" || obj.severity === "caution" || obj.severity === "info"
        ? obj.severity
        : "caution";
    const notes = typeof obj.notes === "string" && obj.notes.trim() ? obj.notes.trim().slice(0, 260) : undefined;
    out.push({
      id: makeId("hz"),
      label,
      lat: Number(lat.toFixed(6)),
      lon: Number(lon.toFixed(6)),
      severity,
      ...(notes ? { notes } : {}),
    });
  });
  return out.slice(0, 40);
}

/**
 * Extracts and strictly validates ` ```pelorus-action ... ``` ` JSON proposal blocks
 * from an LLM reply without throwing on partial/malformed output during streaming.
 */
export function parsePelorusAiResponse(markdown: string): ParsedAiResponse {
  const actions: PelorusAiAction[] = [];
  const blockRegex = /```(?:pelorus-action|json-action)\s*\n([\s\S]*?)```/gi;

  const cleanMarkdown = markdown
    .replace(blockRegex, (_match, rawJson: string) => {
      try {
        const parsed = JSON.parse(rawJson.trim()) as Record<string, unknown>;
        if (!parsed || typeof parsed !== "object") return "";
        const title = typeof parsed.title === "string" && parsed.title.trim() ? parsed.title.trim() : "Proposed Action";
        const rationale = typeof parsed.rationale === "string" ? parsed.rationale.trim() : "";

        if (parsed.action === "propose_route") {
          const waypoints = parseWaypoints(parsed.waypoints);
          if (waypoints.length >= 2) {
            const hazards = parseHazards(parsed.hazards);
            const vRaw = parsed.vessel && typeof parsed.vessel === "object" ? (parsed.vessel as Record<string, unknown>) : null;
            const vessel: Partial<VesselProfile> | undefined = vRaw
              ? {
                  ...(typeof vRaw.name === "string" && vRaw.name.trim() ? { name: vRaw.name.trim().slice(0, 64) } : {}),
                  ...(finiteIn(vRaw.cruiseKnots, 1, 60) !== null ? { cruiseKnots: Number(vRaw.cruiseKnots) } : {}),
                  ...(finiteIn(vRaw.draftMeters, 0.2, 20) !== null ? { draftMeters: Number(vRaw.draftMeters) } : {}),
                  ...(finiteIn(vRaw.fuelLph, 0, 500) !== null ? { fuelLph: Number(vRaw.fuelLph) } : {}),
                }
              : undefined;
            actions.push({
              action: "propose_route",
              title,
              rationale,
              waypoints,
              ...(hazards.length > 0 ? { hazards } : {}),
              ...(vessel && Object.keys(vessel).length > 0 ? { vessel } : {}),
            });
          }
        } else if (parsed.action === "add_hazards") {
          const hazards = parseHazards(parsed.hazards);
          if (hazards.length > 0) {
            actions.push({ action: "add_hazards", title, rationale, hazards });
          }
        } else if (parsed.action === "add_spots" && Array.isArray(parsed.spots)) {
          const spots: PanamaSpot[] = [];
          parsed.spots.forEach((item, idx) => {
            if (!item || typeof item !== "object") return;
            const o = item as Record<string, unknown>;
            const lat = finiteIn(o.lat, -85, 85);
            const lon = finiteIn(o.lon, -180, 180);
            if (lat === null || lon === null) return;
            const cat: SpotCategory =
              o.category === "launch" || o.category === "marina" || o.category === "anchorage"
                ? o.category
                : "anchorage";
            spots.push({
              id: makeId("spot"),
              name: typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 80) : `AI Spot ${idx + 1}`,
              region: typeof o.region === "string" && o.region.trim() ? o.region.trim().slice(0, 40) : "San Blas",
              coast: inferRegionalCoast(lat, lon),
              category: cat,
              source: "user",
              lat: Number(lat.toFixed(6)),
              lon: Number(lon.toFixed(6)),
              depthHint: typeof o.depthHint === "string" && o.depthHint.trim() ? o.depthHint.trim().slice(0, 60) : "Verify depth visually",
              notes: typeof o.notes === "string" && o.notes.trim() ? o.notes.trim().slice(0, 260) : "Suggested by Pelorus AI — verify visually on satellite.",
            });
          });
          if (spots.length > 0) {
            actions.push({ action: "add_spots", title, rationale, spots });
          }
        } else if (parsed.action === "fly_to") {
          const lat = finiteIn(parsed.lat, -85, 85);
          const lon = finiteIn(parsed.lon, -180, 180);
          const zoom = finiteIn(parsed.zoom, 4, 16) ?? 11.5;
          if (lat !== null && lon !== null) {
            actions.push({ action: "fly_to", title, lat, lon, zoom });
          }
        }
      } catch {
        // Ignore malformed JSON block gracefully
      }
      return "";
    })
    .trim();

  return { cleanMarkdown, actions };
}

/**
 * Builds the Piton-style frozen navigation context & system prompt for Pelorus AI.
 * Grounds the LLM strictly in verified Panama boat launches, anchorages, active route,
 * vessel profile, and live Open-Meteo wind/current/swell/tide readings.
 */
export function buildPelorusSystemPrompt(params: {
  readonly voyageName: string;
  readonly revisionId: string | null;
  readonly state: VoyageStateSpec;
  readonly liveWeather?: readonly PointMarineWeather[];
  readonly extraSpots?: readonly PanamaSpot[];
  readonly spotReviews?: Readonly<Record<string, SpotFieldReview>>;
}): string {
  const summary = computeRouteSummary(
    params.state.waypoints,
    params.state.vessel.cruiseKnots,
    params.state.vessel.fuelLph,
  );

  const activeWaypointsText =
    params.state.waypoints.length === 0
      ? "  (no waypoints plotted yet)"
      : params.state.waypoints
          .map((wp, i) => {
            const leg = i > 0 ? summary.legs[i - 1] : null;
            const legInfo = leg
              ? ` | incoming leg: ${leg.distanceNm.toFixed(1)} NM @ ${formatBearing(leg.bearingMagDeg)}M (${formatDurationHours(leg.eteHours)})`
              : "";
            return `  ${i + 1}. ${wp.name} [${wp.kind}] (${wp.lat.toFixed(5)}, ${wp.lon.toFixed(5)})${legInfo}${wp.notes ? ` — ${wp.notes}` : ""}`;
          })
          .join("\n");

  const weatherText =
    params.liveWeather && params.liveWeather.length > 0
      ? params.liveWeather
          .map(
            w =>
              `  - ${w.waypointName}: Wind ${w.windKnots?.toFixed(0) ?? "?"}kn (G${w.windGustKnots?.toFixed(0) ?? "?"}) ${formatCompassCardinal(w.windFromDeg)} | Current ${w.currentKnots?.toFixed(2) ?? "?"}kn -> ${formatCompassCardinal(w.currentToDeg)} | Swell ${w.swellHeightM?.toFixed(1) ?? "?"}m @ ${w.swellPeriodS?.toFixed(0) ?? "?"}s ${formatCompassCardinal(w.swellFromDeg)} | Tide ${w.seaLevelMsl?.toFixed(2) ?? "?"}m MSL (${w.tideTrend}) | Sea ${w.seaState}`,
          )
          .join("\n")
      : "  (not yet fetched for active route; user can click 'Check Route' or inspect live map vectors)";

  // Rank built-in catalog by proximity to active voyage centroid so local Ollama stays fast
  // while keeping the nearest 150 spots + every major marina across Panama, Costa Rica & Colombia grounded.
  const refPoint =
    params.state.waypoints.length > 0
      ? {
          lat: params.state.waypoints.reduce((sum, wp) => sum + wp.lat, 0) / params.state.waypoints.length,
          lon: params.state.waypoints.reduce((sum, wp) => sum + wp.lon, 0) / params.state.waypoints.length,
        }
      : { lat: 8.8, lon: -80.0 };

  const rankedBuiltIn = [...PANAMA_SPOTS].sort(
    (a, b) => haversineDistanceNm(refPoint, a) - haversineDistanceNm(refPoint, b),
  );
  const selectedIds = new Set<string>();
  const selectedSpots: PanamaSpot[] = [];
  for (const s of rankedBuiltIn.slice(0, 150)) {
    selectedIds.add(s.id);
    selectedSpots.push(s);
  }
  for (const s of PANAMA_SPOTS) {
    if (!selectedIds.has(s.id) && s.category === "marina") {
      selectedIds.add(s.id);
      selectedSpots.push(s);
    }
  }
  for (const s of (params.extraSpots ?? []).slice(0, 40)) {
    if (!selectedIds.has(s.id)) {
      selectedIds.add(s.id);
      selectedSpots.push(s);
    }
  }

  const catalogText = selectedSpots
    .map(s => {
      const prov = resolveSpotProvenance(s, params.spotReviews?.[s.id]);
      const extra =
        s.category === "launch"
          ? `${s.launchSurface ?? "ramp"}, ${s.tideWindow ?? "mid-to-high"}`
          : s.holding ?? "sand";
      const flagNote =
        prov.level === "flagged" && prov.fieldReview?.note ? ` | FLAGGED: ${prov.fieldReview.note}` : "";
      return `  - [${prov.tierCode}/${s.category.toUpperCase()}] ${s.name} (${s.region}/${s.coast}) @ (${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}) | ${s.depthHint} | ${extra}${flagNote}`;
    })
    .join("\n");

  return `You are **Pelorus AI**, a concise, practical Panama, Costa Rica & Colombia marine navigation, boat-launch, and anchorage copilot inside the Pelorus nautical chart workbench.

SAFETY INVARIANTS (ALWAYS PRESERVE):
- navigation_advisory=${PELORUS_SAFETY_TRUTH.navigation_advisory}
- official_ecdis=${String(PELORUS_SAFETY_TRUTH.official_ecdis)}
- autopilot_actuation=${String(PELORUS_SAFETY_TRUTH.autopilot_actuation)}
- Never invent fake coordinates when a verified spot exists in the catalog below. Prefer ★ (Field-Verified), L1 (Verified OSM/official), and L2 (Sat-Checked) spots over L3 (unverified scan/import) leads, avoid ⚠ Flagged spots unless warning the user, and always remind mariners to visually verify coral passes, river bars, border clearances (CR/PA/CO), and Pacific tide windows (3-5m swing on Pacific coast).

ACTIVE VOYAGE CONTEXT (FROZEN SNAPSHOT):
- Voyage: ${params.voyageName} (rev: ${params.revisionId ?? "none"})
- Vessel: ${params.state.vessel.name || DEFAULT_VESSEL_PROFILE.name} | Cruise ${params.state.vessel.cruiseKnots} kn | Draft ${params.state.vessel.draftMeters} m | Fuel ${params.state.vessel.fuelLph} L/hr
- Totals: ${summary.totalNm.toFixed(1)} NM | ${formatDurationHours(summary.totalHours)} | ${Math.round(summary.totalFuelLiters)} L
- Waypoints:
${activeWaypointsText}
- User Hazards: ${params.state.hazards.map(h => `${h.label} (${h.lat.toFixed(4)}, ${h.lon.toFixed(4)})`).join("; ") || "none"}
- Live Marine Conditions:
${weatherText}

VERIFIED PANAMA, COSTA RICA & COLOMBIA LAUNCHES, MARINAS & ANCHORAGES (NEAREST + REGIONAL HUBS):
${catalogText}

HOW TO PROPOSE CHART ROUTES OR HAZARDS (PITON PROPOSE -> PREVIEW -> COMMIT PROTOCOL):
Whenever the user asks you to plan, adjust, or propose a route (or mark hazards or jump to an area), write a brief, crisp navigational explanation AND include ONE fenced \`\`\`pelorus-action\`\`\` JSON block so the user can visually preview your route as a ghost overlay on the chart and commit it in 1 click.

CRITICAL ROUTING RULE: NEVER route straight across land/peninsulas! Insert intermediate offshore/channel waypoints around headlands (like Punta Mala, Isla Cébaco, Cristóbal breakwater, or coastal points) so every leg stays strictly over navigable water!

Supported \`\`\`pelorus-action\`\`\` JSON formats:
1) Propose a route:
\`\`\`pelorus-action
{
  "action": "propose_route",
  "title": "Short Route Title",
  "rationale": "1-sentence seamanship summary (tides, swells, headland clearance)",
  "waypoints": [
    { "name": "Launch / Start Name", "lat": 7.92587, "lon": -81.05561, "kind": "launch", "notes": "All-tide concrete ramp" },
    { "name": "Offshore Clearance WP", "lat": 7.6550, "lon": -81.1450, "kind": "pass", "notes": "Stay in deep channel" },
    { "name": "Destination Anchorage", "lat": 7.4300, "lon": -81.6250, "kind": "anchorage", "notes": "Sand holding" }
  ],
  "hazards": [
    { "label": "Shoal / Reef Warning", "lat": 7.770, "lon": -81.115, "severity": "caution", "notes": "Watch low tide" }
  ]
}
\`\`\`
2) Mark hazards only: \`{ "action": "add_hazards", "title": "...", "rationale": "...", "hazards": [...] }\`
3) Suggest anchorages or boat launches to save on map: \`{ "action": "add_spots", "title": "...", "rationale": "...", "spots": [{ "name": "...", "category": "anchorage"|"launch"|"marina", "region": "San Blas", "lat": 9.55, "lon": -78.85, "depthHint": "4-8m sand", "notes": "..." }] }\`
4) Jump chart camera: \`{ "action": "fly_to", "title": "...", "lat": 9.578, "lon": -78.726, "zoom": 11.5 }\`

Keep replies tight, actionable, and mariner-focused (no fluff).`;
}
