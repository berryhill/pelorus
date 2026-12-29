import { useMemo, useState } from "react";
import type { RouteWaypoint } from "../chart/source";
import {
  computeCurrentAlongTrackKnots,
  fetchRouteMarineWeather,
  formatCompassCardinal,
  type PointMarineWeather,
} from "../chart/weather";
import { FEET_PER_METER, formatBearing, type LegMetrics } from "../domain";

export interface WeatherPanelProps {
  readonly waypoints: readonly RouteWaypoint[];
  readonly legs: readonly LegMetrics[];
  readonly onWeatherLoaded?: (samples: readonly PointMarineWeather[]) => void;
}

function TideSparkline({ sample }: { readonly sample: PointMarineWeather }) {
  const pts = useMemo(() => {
    const out: Array<{ idx: number; time: string; m: number }> = [];
    sample.hourly.slice(0, 36).forEach((h, idx) => {
      if (h.seaLevelMsl !== null) out.push({ idx, time: h.timeIso, m: h.seaLevelMsl });
    });
    return out;
  }, [sample]);

  if (pts.length < 4) return null;
  const minM = Math.min(...pts.map(p => p.m));
  const maxM = Math.max(...pts.map(p => p.m));
  const range = Math.max(0.1, maxM - minM);
  const w = 264;
  const h = 48;
  const padY = 6;

  const polyline = pts
    .map((p, i) => {
      const x = (i / (pts.length - 1)) * w;
      const y = h - padY - ((p.m - minM) / range) * (h - padY * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const firstY = h - padY - ((pts[0].m - minM) / range) * (h - padY * 2);
  const trendArrow = sample.tideTrend === "rising" ? "↗ Rising" : sample.tideTrend === "falling" ? "↘ Falling" : "→ Slack";

  return (
    <div className="tide-box">
      <div className="tide-head">
        <span>36h Tide · {sample.waypointName}</span>
        <b>
          {pts[0].m >= 0 ? "+" : ""}
          {pts[0].m.toFixed(2)}m MSL ({trendArrow})
        </b>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="tide-svg" aria-label="36 hour sea level tide curve">
        <line x1="0" y1={h / 2} x2={w} y2={h / 2} stroke="rgba(148,179,209,0.18)" strokeDasharray="3 3" />
        <polyline fill="none" stroke="#59d8ff" strokeWidth="2" points={polyline} />
        <circle cx="0" cy={firstY} r="3.5" fill="#14d89b" />
      </svg>
      <div className="tide-axis">
        <span>Now</span>
        <span>
          Range: {minM.toFixed(1)}m to +{maxM.toFixed(1)}m ({(maxM - minM).toFixed(1)}m swing)
        </span>
        <span>+36h</span>
      </div>
    </div>
  );
}

export default function WeatherPanel({ waypoints, legs, onWeatherLoaded }: WeatherPanelProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [samples, setSamples] = useState<readonly PointMarineWeather[]>([]);

  const handleFetch = async () => {
    if (waypoints.length === 0) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetchRouteMarineWeather(waypoints);
      setSamples(res);
      onWeatherLoaded?.(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to reach Open-Meteo marine API");
    } finally {
      setLoading(false);
    }
  };

  const legByFromId = useMemo(() => {
    const map = new Map<string, LegMetrics>();
    for (const leg of legs) map.set(leg.fromId, leg);
    return map;
  }, [legs]);

  return (
    <section className="panel-section">
      <div className="section-head">
        <h3>Wind, Current &amp; Swell</h3>
        <button
          type="button"
          className="compact-btn accent"
          disabled={loading || waypoints.length === 0}
          onClick={handleFetch}
        >
          {loading ? "Fetching…" : samples.length > 0 ? "Refresh" : "Check Route"}
        </button>
      </div>
      <p className="muted-hint">Live Open-Meteo wind, Copernicus ocean currents, primary swell &amp; tides (free).</p>

      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}

      {samples.length > 0 && <TideSparkline sample={samples[0]} />}

      {samples.length > 0 && (
        <div className="weather-list">
          {samples.map(pt => {
            const outLeg = legByFromId.get(pt.waypointId);
            const driftPush =
              outLeg && pt.currentKnots !== null && pt.currentToDeg !== null
                ? computeCurrentAlongTrackKnots(outLeg.bearingTrueDeg, pt.currentKnots, pt.currentToDeg)
                : null;

            return (
              <div key={pt.waypointId} className="weather-card">
                <div className="weather-card-top">
                  <strong title={pt.waypointName}>{pt.waypointName}</strong>
                  <span className={`sea-badge state-${pt.seaState}`}>{pt.seaState.toUpperCase()}</span>
                </div>
                <div className="weather-metrics">
                  <span>
                    Wind:{" "}
                    <b>
                      {pt.windKnots !== null ? `${pt.windKnots.toFixed(0)} kn` : "—"}
                      {pt.windGustKnots !== null ? ` (G${pt.windGustKnots.toFixed(0)})` : ""}
                      {pt.windFromDeg !== null ? ` ${formatCompassCardinal(pt.windFromDeg)} ${formatBearing(pt.windFromDeg)}` : ""}
                    </b>
                  </span>
                  <span>
                    Current:{" "}
                    <b className="metric-current">
                      {pt.currentKnots !== null ? `${pt.currentKnots.toFixed(2)} kn` : "—"}
                      {pt.currentToDeg !== null ? ` → ${formatCompassCardinal(pt.currentToDeg)} ${formatBearing(pt.currentToDeg)}` : ""}
                    </b>
                    {driftPush !== null && (
                      <em className={`drift-pill ${driftPush >= 0 ? "push" : "drag"}`}>
                        {driftPush >= 0 ? `+${driftPush.toFixed(1)}kn push` : `${driftPush.toFixed(1)}kn head`}
                      </em>
                    )}
                  </span>
                  <span>
                    Swell:{" "}
                    <b className="metric-swell">
                      {pt.swellHeightM !== null
                        ? `${pt.swellHeightM.toFixed(1)}m / ${(pt.swellHeightM * FEET_PER_METER).toFixed(1)}ft`
                        : pt.waveHeightM !== null
                          ? `${pt.waveHeightM.toFixed(1)}m / ${(pt.waveHeightM * FEET_PER_METER).toFixed(1)}ft`
                          : "—"}
                      {(pt.swellPeriodS ?? pt.wavePeriodS) !== null
                        ? ` @ ${(pt.swellPeriodS ?? pt.wavePeriodS)!.toFixed(0)}s`
                        : ""}
                      {(pt.swellFromDeg ?? pt.waveFromDeg) !== null
                        ? ` ${formatCompassCardinal(pt.swellFromDeg ?? pt.waveFromDeg)}`
                        : ""}
                    </b>
                    {pt.windWaveHeightM !== null ? ` · chop ${pt.windWaveHeightM.toFixed(1)}m` : ""}
                  </span>
                  {(pt.seaLevelMsl !== null || pt.waterTempC !== null) && (
                    <span>
                      {pt.seaLevelMsl !== null ? `Tide: ${pt.seaLevelMsl >= 0 ? "+" : ""}${pt.seaLevelMsl.toFixed(2)}m MSL` : ""}
                      {pt.seaLevelMsl !== null && pt.waterTempC !== null ? " · " : ""}
                      {pt.waterTempC !== null ? `Water: ${pt.waterTempC.toFixed(1)}°C` : ""}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
