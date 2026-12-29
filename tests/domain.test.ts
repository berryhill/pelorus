import { describe, expect, it } from "vitest";
import {
  computeRouteSummary,
  estimateMagneticDeclinationDeg,
  formatBearing,
  formatDdm,
  formatDurationHours,
  haversineDistanceNm,
  initialBearingDeg,
  trueToMagneticDeg,
} from "../src/domain";

describe("nautical navigation math", () => {
  it("computes accurate great-circle distance in NM across Panama Bay (Flamenco -> Contadora)", () => {
    const flamenco = { lat: 8.91197, lon: -79.52145 };
    const contadora = { lat: 8.62727, lon: -79.03702 };
    const nm = haversineDistanceNm(flamenco, contadora);
    expect(nm).toBeGreaterThan(32);
    expect(nm).toBeLessThan(35);

    const trueBrg = initialBearingDeg(flamenco, contadora);
    expect(trueBrg).toBeGreaterThan(115);
    expect(trueBrg).toBeLessThan(128);
  });

  it("applies Panama West magnetic declination correctly (West is best -> Mag > True)", () => {
    const dec = estimateMagneticDeclinationDeg(9.15, -79.75);
    expect(dec).toBeLessThan(-3.5);
    expect(dec).toBeGreaterThan(-7.0);
    const mag = trueToMagneticDeg(100, dec);
    expect(mag).toBeGreaterThan(103);
    expect(mag).toBeLessThan(107);
  });

  it("formats nautical DDM coordinates and bearings cleanly", () => {
    expect(formatDdm(7.43241, "lat")).toBe("07°25.94'N");
    expect(formatDdm(-80.19553, "lon")).toBe("080°11.73'W");
    expect(formatBearing(5.2)).toBe("005°");
    expect(formatBearing(359.8)).toBe("000°");
    expect(formatDurationHours(2.5)).toBe("2h 30m");
    expect(formatDurationHours(0.4)).toBe("24m");
  });

  it("computes cumulative route distance, time, and fuel burn", () => {
    const summary = computeRouteSummary(
      [
        { id: "a", lat: 7.4265, lon: -80.1935 },
        { id: "b", lat: 7.456, lon: -79.969 },
        { id: "c", lat: 7.6285, lon: -80.0045 },
      ],
      10,
      20,
    );
    expect(summary.legs).toHaveLength(2);
    expect(summary.totalNm).toBeGreaterThan(22);
    expect(summary.totalNm).toBeLessThan(26);
    expect(summary.totalHours).toBeCloseTo(summary.totalNm / 10, 4);
    expect(summary.totalFuelLiters).toBeCloseTo(summary.totalHours * 20, 4);
  });
});
