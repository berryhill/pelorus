import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import App from "../src/App";
import { MemoryVoyageRepository } from "../src/storage/repository";
import { VoyageApplication } from "../src/workspace";

// Mock MapLibre GL in jsdom since jsdom lacks WebGL2 context
vi.mock("maplibre-gl", () => {
  class MockMarker {
    setLngLat() { return this; }
    setPopup() { return this; }
    addTo() { return this; }
    remove() {}
    on() { return this; }
    getLngLat() { return { lng: -80, lat: 8 }; }
  }
  class MockPopup {
    setDOMContent() { return this; }
  }
  class MockLngLatBounds {
    extend() { return this; }
  }
  class MockMap {
    on() { return this; }
    addControl() { return this; }
    remove() {}
    isStyleLoaded() { return false; }
    getCanvas() { return { style: {} }; }
    flyTo() {}
    fitBounds() {}
    resetNorth() {}
    getZoom() { return 8; }
    getLayer() { return null; }
    getSource() { return null; }
    getBounds() {
      return { getWest: () => -81, getSouth: () => 7, getEast: () => -79, getNorth: () => 9 };
    }
  }
  return {
    default: {
      Map: MockMap,
      Marker: MockMarker,
      Popup: MockPopup,
      LngLatBounds: MockLngLatBounds,
      ScaleControl: class {},
      AttributionControl: class {},
      addProtocol: vi.fn(),
    },
  };
});

describe("Pelorus workbench UI", () => {
  it("renders Piton-style workbench shell with Panama voyages, telemetry, and safety invariants", async () => {
    const app = await VoyageApplication.open(new MemoryVoyageRepository());
    render(<App app={app} />);

    expect(screen.getByText("PELORUS")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Playa Venao → Isla Iguana" })).toBeInTheDocument();
    expect(screen.getByTestId("total-nm").textContent).toMatch(/NM$/);
    expect(screen.getByText("visual_verification_required")).toBeInTheDocument();

    // Switch to Custody tab and verify immutable revision source is visible
    fireEvent.click(screen.getByRole("tab", { name: /Custody/i }));
    expect(screen.getByText(/Canonical Source/i)).toBeInTheDocument();

    // Switch to Launches & Spots directory and filter to boat ramps, Bocas, Costa Rica & Colombia
    fireEvent.click(screen.getByRole("tab", { name: /Launches & Spots/i }));
    fireEvent.click(screen.getByRole("button", { name: "Ramps" }));
    expect(screen.getByText("Puerto Mutis Ramp (Montijo)")).toBeInTheDocument();
    expect(screen.getByText("Muelle Público de Gamboa (Gatun Lake)")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter spots by region"), { target: { value: "Bocas del Toro" } });
    fireEvent.click(screen.getByRole("button", { name: "Anchors" }));
    expect(screen.getByText("Red Frog Marina / Bahía Honda")).toBeInTheDocument();
    expect(screen.getByText("Cayo Zapatilla No. 1 (West Sand Lee)")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Filter spots by region"), { target: { value: "CO Cartagena & Rosario" } });
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(screen.getByText("Cartagena — Club Náutico de Veleros")).toBeInTheDocument();

    // Filter to L1 Verified spots and verify external source links + field verification workflow
    fireEvent.click(screen.getByRole("button", { name: /^L1 \(/i }));
    expect(screen.getByText("Cartagena — Club Náutico de Veleros")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /NoForeignland/i }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: /Google Maps/i }).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: /Club Náutico Cartagena Official/i })).toHaveAttribute(
      "href",
      "https://www.clubnauticocartagena.com/",
    );

    // Log a personal field verification note on the first visible spot and confirm it promotes to ★ (1)
    fireEvent.click(screen.getAllByRole("button", { name: "✓ Verify" })[0]);
    fireEvent.change(screen.getByLabelText("Field verification note"), {
      target: { value: "Good holding & dinghy dock" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save Verified" }));
    fireEvent.click(await screen.findByRole("button", { name: /^★ \(1\)$/i }));
    expect(await screen.findByText(/Good holding & dinghy dock/i)).toBeInTheDocument();

    // Toggle Allen Coral Atlas 5m Reef/Sand overlay chip and verify benthic legend renders
    expect(screen.queryByTestId("benthic-legend")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reef/Sand" }));
    expect(await screen.findByTestId("benthic-legend")).toBeInTheDocument();

    // Switch back to Voyages & Layers and toggle Focus mode
    fireEvent.click(screen.getByRole("tab", { name: /Voyages & Layers/i }));
    fireEvent.click(screen.getByRole("button", { name: "Focus" }));
    expect(screen.queryByText("Jump to Panama · CR · CO")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Exit Focus" }));
    expect(screen.getByText("Jump to Panama · CR · CO")).toBeInTheDocument();
  }, 30_000);
});
