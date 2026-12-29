import { describe, expect, it } from "vitest";
import { parsePelorusAiResponse } from "../src/ai/protocol";
import { parseCoralAtlasSandPockets, parseOverpassSpots } from "../src/chart/discover";
import { exportSpotsGpx, parseSpotsPackFile } from "../src/chart/io";
import { inferRegionalCoast, PANAMA_REGIONS, PANAMA_SPOTS } from "../src/chart/panama";
import { TILE_SOURCES, tileToWebMercatorBbox } from "../src/chart/tileCache";

describe("Bocas & San Blas verified catalog, Overpass/Coral Atlas discovery & GPX packs", () => {
  it("includes comprehensive satellite-verified San Blas & Bocas del Toro anchorages with unique IDs", () => {
    const ids = PANAMA_SPOTS.map(s => s.id);
    expect(new Set(ids).size).toBe(ids.length);

    const sanBlas = PANAMA_SPOTS.filter(s => s.region === "San Blas");
    expect(sanBlas.length).toBeGreaterThanOrEqual(45);
    expect(sanBlas.some(s => s.name.includes("Porvenir"))).toBe(true);
    expect(sanBlas.some(s => s.name.includes("Banedup"))).toBe(true);
    expect(sanBlas.some(s => s.name.includes("Isla Perro"))).toBe(true);
    expect(sanBlas.some(s => s.name.includes("Coco Bandero"))).toBe(true);
    expect(sanBlas.some(s => s.name.includes("Snug Harbor"))).toBe(true);
    expect(sanBlas.some(s => s.name.includes("Waisaladup"))).toBe(true);
    expect(sanBlas.some(s => s.name.includes("Caledonia"))).toBe(true);
    expect(sanBlas.some(s => s.name.includes("Cartí") && s.category === "launch")).toBe(true);

    // Verify corrected Isla Pino coordinate sits in actual eastern Guna Yala (~ -77.76)
    const islaPino = sanBlas.find(s => s.id === "anc-isla-pinos");
    expect(islaPino).toBeDefined();
    expect(islaPino!.lon).toBeGreaterThan(-77.82);
    expect(islaPino!.lon).toBeLessThan(-77.70);

    const bocas = PANAMA_SPOTS.filter(s => s.region === "Bocas del Toro");
    expect(bocas.length).toBeGreaterThanOrEqual(27);
    expect(bocas.filter(s => s.category === "anchorage").length).toBeGreaterThanOrEqual(24);
    expect(bocas.some(s => s.name.includes("Dolphin Bay"))).toBe(true);
    expect(bocas.some(s => s.name.includes("Red Frog"))).toBe(true);
    expect(bocas.some(s => s.name.includes("Crawl Cay"))).toBe(true);
    expect(bocas.some(s => s.name.includes("Zapatilla"))).toBe(true);
    expect(bocas.some(s => s.name.includes("Bluefield"))).toBe(true);
    expect(bocas.some(s => s.name.includes("Starfish Beach"))).toBe(true);
    expect(bocas.some(s => s.name.includes("Boca del Drago"))).toBe(true);
    expect(bocas.some(s => s.name.includes("Chiriquí Grande") && s.category === "launch")).toBe(true);

    // Verify full Panama + Costa Rica + Colombia catalog across every coast, archipelago & lake (425+ verified spots)
    const launches = PANAMA_SPOTS.filter(s => s.category === "launch");
    const marinas = PANAMA_SPOTS.filter(s => s.category === "marina");
    const anchorages = PANAMA_SPOTS.filter(s => s.category === "anchorage");
    expect(PANAMA_SPOTS.length).toBeGreaterThanOrEqual(425);
    expect(launches.length).toBeGreaterThanOrEqual(84);
    expect(marinas.length).toBeGreaterThanOrEqual(28);
    expect(anchorages.length).toBeGreaterThanOrEqual(310);

    // Costa Rica & Colombia regional coverage + jump regions
    const costaRica = PANAMA_SPOTS.filter(s => s.region.startsWith("CR "));
    const colombia = PANAMA_SPOTS.filter(s => s.region.startsWith("CO "));
    expect(costaRica.length).toBeGreaterThanOrEqual(50);
    expect(colombia.length).toBeGreaterThanOrEqual(48);
    expect(PANAMA_REGIONS.length).toBeGreaterThanOrEqual(21);
    expect(costaRica.some(s => s.name.includes("Marina Papagayo"))).toBe(true);
    expect(costaRica.some(s => s.name.includes("Marina Pez Vela"))).toBe(true);
    expect(costaRica.some(s => s.name.includes("Golfito Marina Village"))).toBe(true);
    expect(costaRica.some(s => s.name.includes("Sierpe River") && s.category === "launch")).toBe(true);
    expect(costaRica.some(s => s.name.includes("Moín") && s.coast === "Caribbean")).toBe(true);
    expect(colombia.some(s => s.name.includes("Sapzurro"))).toBe(true);
    expect(colombia.some(s => s.name.includes("Club Náutico de Veleros"))).toBe(true);
    expect(colombia.some(s => s.name.includes("Marina Santa Marta"))).toBe(true);
    expect(colombia.some(s => s.name.includes("Santa Catalina Harbor"))).toBe(true);
    expect(colombia.some(s => s.name.includes("Ensenada de Utría") && s.coast === "Pacific")).toBe(true);

    // Verify regional coast inference across CR Pacific/Caribbean, Panama Canal/coasts, San Andrés, and CO Caribbean/Pacific
    expect(inferRegionalCoast(10.64026, -85.65392)).toBe("Pacific"); // CR Papagayo
    expect(inferRegionalCoast(9.99864, -83.07858)).toBe("Caribbean"); // CR Moín / Limón
    expect(inferRegionalCoast(9.15, -79.75)).toBe("Canal"); // Panama Canal
    expect(inferRegionalCoast(8.65869, -77.3628)).toBe("Caribbean"); // CO Sapzurro
    expect(inferRegionalCoast(8.41141, -76.77727)).toBe("Caribbean"); // CO Necoclí / Urabá
    expect(inferRegionalCoast(13.38303, -81.378)).toBe("Caribbean"); // CO Providencia
    expect(inferRegionalCoast(5.99461, -77.34118)).toBe("Pacific"); // CO Utría Chocó

    expect(PANAMA_SPOTS.filter(s => s.region === "San Blas").length).toBeGreaterThanOrEqual(78);
    expect(PANAMA_SPOTS.filter(s => s.region === "Bocas del Toro").length).toBeGreaterThanOrEqual(38);
    expect(PANAMA_SPOTS.filter(s => s.region === "Las Perlas").length).toBeGreaterThanOrEqual(42);
    expect(PANAMA_SPOTS.filter(s => s.region === "Portobelo").length).toBeGreaterThanOrEqual(20);
    expect(PANAMA_SPOTS.filter(s => s.region === "Coiba").length).toBeGreaterThanOrEqual(33);
    expect(PANAMA_SPOTS.filter(s => s.region === "Boca Chica").length).toBeGreaterThanOrEqual(25);
    expect(PANAMA_SPOTS.filter(s => s.region === "Darién").length).toBeGreaterThanOrEqual(9);
    expect(PANAMA_SPOTS.filter(s => s.region === "Escudo / Costa Abajo").length).toBeGreaterThanOrEqual(15);
    expect(launches.some(s => s.name.includes("Gamboa"))).toBe(true);
    expect(launches.some(s => s.name.includes("La Arenosa"))).toBe(true);
    expect(launches.some(s => s.name.includes("Puerto Pedregal"))).toBe(true);
    expect(launches.some(s => s.name.includes("Puerto Coquira"))).toBe(true);
    expect(launches.some(s => s.name.includes("Puerto Quimba"))).toBe(true);
    expect(launches.some(s => s.name.includes("El Salado"))).toBe(true);
    expect(launches.some(s => s.name.includes("La Guaira"))).toBe(true);
    expect(launches.some(s => s.name.includes("Pixvae"))).toBe(true);
    expect(anchorages.some(s => s.name.includes("Escudo de Veraguas"))).toBe(true);
    expect(anchorages.some(s => s.name.includes("Bahía Piñas"))).toBe(true);
    expect(anchorages.some(s => s.name.includes("Puerto Obaldía"))).toBe(true);
    expect(anchorages.some(s => s.name.includes("Isla Chepillo"))).toBe(true);
    expect(anchorages.some(s => s.name.includes("Mandinga Bay"))).toBe(true);
  });

  it("classifies Overpass OSM slipways, anchorages, moorings & harbors and deduplicates nearby curated spots", () => {
    const parsed = parseOverpassSpots(
      [
        { type: "node", id: 1, lat: 9.4421, lon: -78.599, tags: { "seamark:type": "anchorage", name: "Narganá West Anchorage" } },
        { type: "way", id: 2, center: { lat: 8.51, lon: -79.89 }, tags: { leisure: "slipway", surface: "concrete", name: "San Carlos Ramp" } },
        { type: "node", id: 3, lat: 7.5585, lon: -80.0188, tags: { leisure: "slipway", name: "El Arenal Duplicate" } },
        { type: "node", id: 4, lat: 9.339, lon: -82.229, tags: { mooring: "yes", name: "Carenero Public Mooring" } },
        { type: "node", id: 5, lat: 9.338, lon: -82.237, tags: { mooring: "private", name: "Private Dock Mooring" } },
      ],
      PANAMA_SPOTS,
    );
    expect(parsed).toHaveLength(3);
    expect(parsed[0].category).toBe("anchorage");
    expect(parsed[0].source).toBe("osm");
    expect(parsed[1].category).toBe("launch");
    expect(parsed[1].launchSurface).toBe("concrete-ramp");
    expect(parsed[2].category).toBe("anchorage");
    expect(parsed[2].name).toBe("Carenero Public Mooring");
  });

  it("parses Allen Coral Atlas 5m sheltered lagoons, snaps onto nearby Sand patches, and deduplicates", () => {
    const geomFeatures = [
      {
        id: "geom.1",
        properties: { class_name: "Deep Lagoon", area_sqkm: 0.14 },
        geometry: {
          type: "Polygon",
          coordinates: [[[-78.41, 9.39], [-78.40, 9.39], [-78.40, 9.40], [-78.41, 9.40], [-78.41, 9.39]]],
        },
      },
      // Reef Crest must be ignored (not sheltered!)
      {
        id: "geom.2",
        properties: { class_name: "Reef Crest", area_sqkm: 0.25 },
        geometry: {
          type: "Polygon",
          coordinates: [[[-78.42, 9.42], [-78.41, 9.42], [-78.41, 9.43], [-78.42, 9.42]]],
        },
      },
      // Right on top of curated Swimming Pool (must be deduplicated)
      {
        id: "geom.3",
        properties: { class_name: "Deep Lagoon", area_sqkm: 0.2 },
        geometry: {
          type: "Polygon",
          coordinates: [[[-78.726, 9.577], [-78.724, 9.577], [-78.724, 9.578], [-78.726, 9.577]]],
        },
      },
    ];
    const benthicFeatures = [
      {
        id: "benth.1",
        properties: { class_name: "Sand", area_sqkm: 0.04 },
        geometry: {
          type: "Polygon",
          coordinates: [[[-78.406, 9.394], [-78.404, 9.394], [-78.404, 9.396], [-78.406, 9.394]]],
        },
      },
    ];

    const pockets = parseCoralAtlasSandPockets(geomFeatures, benthicFeatures, PANAMA_SPOTS);
    expect(pockets).toHaveLength(1);
    expect(pockets[0].source).toBe("benthic");
    expect(pockets[0].category).toBe("anchorage");
    expect(pockets[0].region).toBe("San Blas");
    expect(pockets[0].holding).toContain("Sand");
    expect(pockets[0].lat).toBeCloseTo(9.3946, 3);
    expect(pockets[0].lon).toBeCloseTo(-78.4053, 3);
  });

  it("computes valid EPSG:3857 Web Mercator WMS URLs for Allen Coral Atlas 5m benthic tiles", () => {
    const [minX, minY, maxX, maxY] = tileToWebMercatorBbox(1, 0, 0);
    expect(minX).toBeCloseTo(-20037508.34, 1);
    expect(maxX).toBeCloseTo(0, 1);
    expect(minY).toBeCloseTo(0, 1);
    expect(maxY).toBeCloseTo(20037508.34, 1);

    const url = TILE_SOURCES["coral-benthic"].url(14, 4609, 7754);
    expect(url).toContain("allencoralatlas.org/geoserver/ows");
    expect(url).toContain("coral-atlas:benthic_data_verbose");
    expect(url).toContain("EPSG:3857");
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
