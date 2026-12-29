import { useState } from "react";
import type { RouteWaypoint } from "../chart/source";
import { fetchRouteMarineWeather, type PointMarineWeather } from "../chart/weather";
import { FEET_PER_METER, formatBearing } from "../domain";

export interface WeatherPanelProps {
  readonly waypoints: readonly RouteWaypoint[];
}

export default function WeatherPanel({ waypoints }: WeatherPanelProps) {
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
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to reach Open-Meteo marine API");
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="panel-section">
      <div className="section-head">
        <h3>Marine Weather</h3>
        <button
          type="button"
          className="compact-btn accent"
          disabled={loading || waypoints.length === 0}
          onClick={handleFetch}
        >
          {loading ? "Fetching…" : samples.length > 0 ? "Refresh" : "Check Route"}
        </button>
      </div>
      <p className="muted-hint">Live Open-Meteo wind &amp; swell (free, zero API key).</p>

      {error && (
        <div className="inline-error" role="alert">
          {error}
        </div>
      )}

      {samples.length > 0 && (
        <div className="weather-list">
          {samples.map(pt => (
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
                    {pt.windDirDeg !== null ? ` ${formatBearing(pt.windDirDeg)}` : ""}
                  </b>
                </span>
                <span>
                  Swell:{" "}
                  <b>
                    {pt.waveHeightM !== null
                      ? `${pt.waveHeightM.toFixed(1)}m / ${(pt.waveHeightM * FEET_PER_METER).toFixed(1)}ft`
                      : "—"}
                    {pt.wavePeriodS !== null ? ` @ ${pt.wavePeriodS.toFixed(0)}s` : ""}
                  </b>
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
