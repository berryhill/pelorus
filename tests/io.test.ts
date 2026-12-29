import { describe, expect, it } from "vitest";
import {
  exportFloatPlanCsv,
  exportVoyageGeoJson,
  exportVoyageGpx,
  exportVoyageKml,
  parseImportedRouteFile,
} from "../src/chart/io";
import { STARTER_VOYAGES } from "../src/chart/panama";

describe("route import & export interoperability", () => {
  const sample = STARTER_VOYAGES[0];

  it("round-trips GPX 1.1 cleanly with coordinates and waypoint names", () => {
    const gpx = exportVoyageGpx(sample.name, sample.state);
    expect(gpx).toContain('<gpx version="1.1"');
    expect(gpx).toContain("official_ecdis=false");

    const parsed = parseImportedRouteFile("venao.gpx", gpx);
    expect(parsed.waypoints).toHaveLength(sample.state.waypoints.length);
    expect(parsed.waypoints[0].name).toBe(sample.state.waypoints[0].name);
    expect(parsed.waypoints[0].lat).toBeCloseTo(sample.state.waypoints[0].lat, 5);
    expect(parsed.waypoints[0].lon).toBeCloseTo(sample.state.waypoints[0].lon, 5);
  });

  it("round-trips GeoJSON FeatureCollection with route line and hazards", () => {
    const geojson = exportVoyageGeoJson(sample.name, sample.state);
    const parsed = parseImportedRouteFile("venao.geojson", geojson);
    expect(parsed.waypoints).toHaveLength(sample.state.waypoints.length);
    expect(parsed.hazards).toHaveLength(sample.state.hazards.length);
  });

  it("round-trips Google Earth KML 2.2", () => {
    const kml = exportVoyageKml(sample.name, sample.state);
    expect(kml).toContain("<LineString>");
    const parsed = parseImportedRouteFile("venao.kml", kml);
    expect(parsed.waypoints).toHaveLength(sample.state.waypoints.length);
  });

  it("exports an RFC-4180 Float Plan CSV with leg telemetry", () => {
    const csv = exportFloatPlanCsv(sample.name, sample.state);
    const lines = csv.trim().split("\n");
    expect(lines[0]).toContain("official_ecdis=false");
    expect(lines[1]).toContain("Distance_NM,Bearing_True,Bearing_Mag");
    expect(lines).toHaveLength(2 + sample.state.waypoints.length - 1);
  });
});
