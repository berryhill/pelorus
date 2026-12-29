import { describe, expect, it } from "vitest";
import { parsePelorusAiResponse } from "../src/ai/protocol";
import { parseOverpassSpots } from "../src/chart/discover";
import { exportSpotsGpx, parseSpotsPackFile } from "../src/chart/io";
import { PANAMA_SPOTS } from "../src/chart/panama";

describe("San Blas catalog, Overpass OSM discovery & GPX spots packs", () => {
  it("includes comprehensive built-in San Blas cruiser anchorages & mainland access", () => {
    const sanBlas = PANAMA_SPOTS.filter(s => s.region === "San Blas");
    expect(sanBlas.length).toBeGreaterThanOrEqual(14);
    expect(sanBlas.some(s => s.name.includes("Porvenir"))).toBe(true);
    expect(sanBlas.some(s => s.name.includes("Banedup"))).toBe(true);
    expect(sanBlas.some(s => s.name.includes("Isla Perro"))).toBe(true);
    expect(sanBlas.some(s => s.name.includes("Coco Bandero"))).toBe(true);
    expect(sanBlas.some(s => s.name.includes("Snug Harbor"))).toBe(true);
    expect(sanBlas.some(s => s.name.includes("Cartí") && s.category === "launch")).toBe(true);
  });

  it("classifies Overpass OSM slipways, anchorages, and harbors and deduplicates nearby curated spots", () => {
    const parsed = parseOverpassSpots(
      [
        { type: "node", id: 1, lat: 9.4421, lon: -78.587, tags: { "seamark:type": "anchorage", name: "Narganá South Anchorage" } },
        { type: "way", id: 2, center: { lat: 8.51, lon: -79.89 }, tags: { leisure: "slipway", surface: "concrete", name: "San Carlos Ramp" } },
        // Duplicate right on top of Playa El Arenal curated launch (should be deduplicated!)
        { type: "node", id: 3, lat: 7.5585, lon: -80.0188, tags: { leisure: "slipway", name: "El Arenal Duplicate" } },
      ],
      PANAMA_SPOTS,
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0].category).toBe("anchorage");
    expect(parsed[0].source).toBe("osm");
    expect(parsed[1].category).toBe("launch");
    expect(parsed[1].launchSurface).toBe("concrete-ramp");
  });

  it("round-trips custom anchorages/launches via GPX spots pack import & export", () => {
    const sampleSpots = PANAMA_SPOTS.filter(s => s.region === "San Blas").slice(0, 4);
    const gpx = exportSpotsGpx(sampleSpots);
    expect(gpx).toContain("<wpt ");
    const imported = parseSpotsPackFile("san-blas-pack.gpx", gpx);
    expect(imported).toHaveLength(4);
    expect(imported[0].source).toBe("user");
  });

  it("parses Pelorus AI add_spots proposals cleanly", () => {
    const reply = `Here are two calm spots:\n\`\`\`pelorus-action\n{"action":"add_spots","title":"Calm San Blas Spots","rationale":"Good NE lee","spots":[{"name":"Pelican Cay Pool","category":"anchorage","region":"San Blas","lat":9.561,"lon":-78.891,"depthHint":"5m sand","notes":"Protected lee"}]}\n\`\`\``;
    const res = parsePelorusAiResponse(reply);
    expect(res.actions).toHaveLength(1);
    expect(res.actions[0].action).toBe("add_spots");
  });
});
