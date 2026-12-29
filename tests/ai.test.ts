import { describe, expect, it } from "vitest";
import { buildPelorusSystemPrompt, parsePelorusAiResponse } from "../src/ai/protocol";
import { STARTER_VOYAGES } from "../src/chart/panama";

describe("Pelorus AI frozen context & pelorus-action/v1 parser", () => {
  it("builds a frozen system prompt grounded in Panama launches, anchorages & safety invariants", () => {
    const tpl = STARTER_VOYAGES[0];
    const prompt = buildPelorusSystemPrompt({
      voyageName: tpl.name,
      revisionId: "rev-test1234",
      state: tpl.state,
      spotReviews: {
        "launch-el-arenal": {
          spotId: "launch-el-arenal",
          status: "flagged",
          note: "Heavy shorebreak today",
          updatedAt: "2026-12-29T18:00:00Z",
        },
      },
    });
    expect(prompt).toContain("official_ecdis=false");
    expect(prompt).toContain("visual_verification_required");
    expect(prompt).toContain("Puerto Mutis Ramp");
    expect(prompt).toContain("[L1/LAUNCH] Puerto Mutis Ramp");
    expect(prompt).toContain("Playa El Arenal Launch (Pedasí)");
    expect(prompt).toContain("FLAGGED: Heavy shorebreak today");
    expect(prompt).toContain("pelorus-action");
  });

  it("extracts and validates structured route and hazard proposals cleanly", () => {
    const raw = `Take the concrete ramp at Puerto Mutis and stay in the Montijo channel.

\`\`\`pelorus-action
{
  "action": "propose_route",
  "title": "Mutis to Coiba Day Run",
  "rationale": "All-tide concrete ramp with offshore clearance past Cébaco",
  "waypoints": [
    { "name": "Puerto Mutis Ramp", "lat": 7.92587, "lon": -81.05561, "kind": "launch" },
    { "name": "Montijo Exit", "lat": 7.655, "lon": -81.145, "kind": "pass" },
    { "name": "Bahía Damas", "lat": 7.43, "lon": -81.625, "kind": "anchorage" }
  ],
  "hazards": [
    { "label": "Montijo Sandbar", "lat": 7.77, "lon": -81.115, "severity": "caution" }
  ]
}
\`\`\`
`;
    const parsed = parsePelorusAiResponse(raw);
    expect(parsed.cleanMarkdown).toContain("Puerto Mutis");
    expect(parsed.cleanMarkdown).not.toContain("pelorus-action");
    expect(parsed.actions).toHaveLength(1);
    const act = parsed.actions[0];
    expect(act.action).toBe("propose_route");
    if (act.action === "propose_route") {
      expect(act.waypoints).toHaveLength(3);
      expect(act.waypoints[0].kind).toBe("launch");
      expect(act.hazards).toHaveLength(1);
    }
  });

  it("ignores malformed action JSON without crashing", () => {
    const raw = "Advice here.\n```pelorus-action\n{ broken json\n```";
    const parsed = parsePelorusAiResponse(raw);
    expect(parsed.cleanMarkdown).toBe("Advice here.");
    expect(parsed.actions).toHaveLength(0);
  });
});
