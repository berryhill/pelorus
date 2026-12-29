import { describe, expect, it } from "vitest";
import {
  classifySeaState,
  computeCurrentAlongTrackKnots,
  formatCompassCardinal,
  mergeOpenMeteoPoint,
} from "../src/chart/weather";

describe("live marine wind, ocean current, swell & tide engine", () => {
  it("computes favorable, adverse, and beam current push/drag accurately", () => {
    // Heading 180° (South) with 1.5 kn current setting 180° (South) -> +1.5 kn push
    expect(computeCurrentAlongTrackKnots(180, 1.5, 180)).toBeCloseTo(1.5, 2);
    // Heading 000° (North) against 1.5 kn current setting 180° -> -1.5 kn head current
    expect(computeCurrentAlongTrackKnots(0, 1.5, 180)).toBeCloseTo(-1.5, 2);
    // Beam current (90° offset) -> ~0 kn along track
    expect(computeCurrentAlongTrackKnots(90, 2.0, 180)).toBeCloseTo(0, 2);
  });

  it("parses Open-Meteo Forecast + Marine batch payloads with km/h->kn conversion and tide trend", () => {
    const merged = mergeOpenMeteoPoint(
      {
        current: { time: "2026-12-28T21:15", wind_speed_10m: 15.4, wind_gusts_10m: 28.2, wind_direction_10m: 7 },
        hourly: {
          time: ["2026-12-28T21:00", "2026-12-28T22:00", "2026-12-28T23:00"],
          wind_speed_10m: [15.4, 14.0, 12.2],
          wind_gusts_10m: [28.2, 24.0, 20.0],
          wind_direction_10m: [7, 10, 15],
        },
      },
      {
        current: {
          time: "2026-12-28T21:15",
          wave_height: 0.8,
          wave_period: 6.85,
          wave_direction: 68,
          swell_wave_height: 0.52,
          swell_wave_period: 10.4,
          swell_wave_direction: 211,
          wind_wave_height: 0.54,
          wind_wave_period: 2.6,
          ocean_current_velocity: 1.852, // exactly 1.00 kn
          ocean_current_direction: 180,
          sea_level_height_msl: 1.1,
          sea_surface_temperature: 29.1,
        },
        hourly: {
          time: ["2026-12-28T21:00", "2026-12-28T22:00", "2026-12-28T23:00"],
          wave_height: [0.8, 0.85, 0.9],
          wave_period: [6.8, 7.0, 7.2],
          wave_direction: [68, 70, 72],
          swell_wave_height: [0.52, 0.55, 0.58],
          swell_wave_period: [10.4, 10.6, 10.8],
          swell_wave_direction: [211, 210, 208],
          wind_wave_height: [0.54, 0.5, 0.45],
          wind_wave_period: [2.6, 2.5, 2.4],
          ocean_current_velocity: [1.852, 2.2, 2.5],
          ocean_current_direction: [180, 185, 190],
          sea_level_height_msl: [1.1, 1.55, 1.92],
        },
      },
    );

    expect(merged.current.windKnots).toBe(15.4);
    expect(merged.current.currentKnots).toBeCloseTo(1.0, 2);
    expect(merged.current.currentToDeg).toBe(180);
    expect(merged.current.swellHeightM).toBe(0.52);
    expect(merged.current.swellPeriodS).toBe(10.4);
    expect(merged.current.waterTempC).toBe(29.1);
    expect(merged.tideTrend).toBe("rising");
    expect(merged.hourly).toHaveLength(3);
  });

  it("formats compass cardinals and sea state thresholds", () => {
    expect(formatCompassCardinal(0)).toBe("N");
    expect(formatCompassCardinal(211)).toBe("SSW");
    expect(formatCompassCardinal(180)).toBe("S");
    expect(classifySeaState(9, 0.6, 0.5)).toBe("calm");
    expect(classifySeaState(15, 0.8, 0.5)).toBe("moderate");
    expect(classifySeaState(25, 2.5, 1.2)).toBe("rough");
  });
});
