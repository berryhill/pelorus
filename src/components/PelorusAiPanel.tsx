import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchPelorusAiStatus,
  streamPelorusAiChat,
  type AiHarnessId,
  type AiHarnessInfo,
} from "../ai/client";
import {
  buildPelorusSystemPrompt,
  parsePelorusAiResponse,
  type AddHazardsAction,
  type AddSpotsAction,
  type FlyToAction,
  type PelorusAiAction,
  type ProposeRouteAction,
} from "../ai/protocol";
import type { PanamaSpot } from "../chart/panama";
import type { SpotFieldReview } from "../chart/provenance";
import type { VoyageStateSpec } from "../chart/source";
import type { PointMarineWeather } from "../chart/weather";
import { computeRouteSummary, formatDurationHours, makeId } from "../domain";

export interface PelorusAiPanelProps {
  readonly voyageName: string;
  readonly revisionId: string | null;
  readonly state: VoyageStateSpec;
  readonly liveWeather: readonly PointMarineWeather[];
  readonly extraSpots: readonly PanamaSpot[];
  readonly aiEnabled?: boolean;
  readonly onOpenDownloadLocal?: () => void;
  readonly spotReviews?: Readonly<Record<string, SpotFieldReview>>;
  readonly previewProposal: ProposeRouteAction | null;
  readonly onPreviewProposal: (proposal: ProposeRouteAction | null) => void;
  readonly onCommitRouteProposal: (proposal: ProposeRouteAction, asNewVoyage: boolean) => Promise<void>;
  readonly onCommitHazardsProposal: (proposal: AddHazardsAction) => Promise<void>;
  readonly onCommitSpotsProposal: (proposal: AddSpotsAction) => Promise<void>;
  readonly onFlyTo: (action: FlyToAction) => void;
}

interface ChatTurn {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly streaming?: boolean;
  readonly harnessLabel?: string;
}

const QUICK_PROMPTS = [
  "Plan a safe launch-to-anchorage route from Puerto Mutis to Bahía Damas (Coiba)",
  "Find sheltered San Blas anchorages for 18kn NE trade winds and pin them",
  "Plan a San Blas island-hopping route from Porvenir through Lemon Cays, Chichime & Holandeses",
  "Review my current route for wind, current drift & Pacific tide risks",
];

export default function PelorusAiPanel({
  voyageName,
  revisionId,
  state,
  liveWeather,
  extraSpots,
  aiEnabled = true,
  onOpenDownloadLocal,
  spotReviews,
  previewProposal,
  onPreviewProposal,
  onCommitRouteProposal,
  onCommitHazardsProposal,
  onCommitSpotsProposal,
  onFlyTo,
}: PelorusAiPanelProps) {
  const [harnesses, setHarnesses] = useState<readonly AiHarnessInfo[]>([]);
  const [selectedHarness, setSelectedHarness] = useState<AiHarnessId>("antigravity");
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [turns, setTurns] = useState<readonly ChatTurn[]>([]);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamStatus, setStreamStatus] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [committedActionKeys, setCommittedActionKeys] = useState<Record<string, boolean>>({});
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!aiEnabled) {
      setStatusLoading(false);
      return;
    }
    let active = true;
    setStatusLoading(true);
    fetchPelorusAiStatus()
      .then(info => {
        if (!active) return;
        setHarnesses(info.harnesses);
        setSelectedHarness(info.recommended);
        const rec = info.harnesses.find(h => h.id === info.recommended) ?? info.harnesses[0];
        if (rec) setSelectedModel(rec.defaultModel);
        setStatusError(null);
      })
      .catch(err => {
        if (!active) return;
        setStatusError(err instanceof Error ? err.message : "AI relay unavailable");
      })
      .finally(() => {
        if (active) setStatusLoading(false);
      });
    return () => {
      active = false;
    };
  }, [aiEnabled]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [turns, streamStatus]);

  const activeHarnessInfo = useMemo(
    () => harnesses.find(h => h.id === selectedHarness) ?? null,
    [harnesses, selectedHarness],
  );

  const handleHarnessChange = (id: AiHarnessId) => {
    setSelectedHarness(id);
    const info = harnesses.find(h => h.id === id);
    if (info) setSelectedModel(info.defaultModel);
  };

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? draft).trim();
    if (!text || streaming) return;
    if (!activeHarnessInfo?.available) {
      setChatError(activeHarnessInfo?.reason || "Selected AI harness is not available");
      return;
    }

    setDraft("");
    setChatError(null);
    const userTurn: ChatTurn = { id: makeId("msg"), role: "user", content: text };
    const assistantId = makeId("msg");
    const historyForApi = [...turns, userTurn].map(t => ({ role: t.role, content: t.content }));

    setTurns(prev => [
      ...prev,
      userTurn,
      {
        id: assistantId,
        role: "assistant",
        content: "",
        streaming: true,
        harnessLabel: `${activeHarnessInfo.label} · ${selectedModel || activeHarnessInfo.defaultModel}`,
      },
    ]);

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setStreaming(true);
    setStreamStatus("Freezing chart context & connecting…");

    const systemPrompt = buildPelorusSystemPrompt({
      voyageName,
      revisionId,
      state,
      liveWeather,
      extraSpots,
      spotReviews,
    });

    try {
      const fullReply = await streamPelorusAiChat({
        harness: selectedHarness,
        model: selectedModel || activeHarnessInfo.defaultModel,
        systemPrompt,
        messages: historyForApi,
        signal: ctrl.signal,
        onStatus: setStreamStatus,
        onDelta: delta => {
          setStreamStatus(null);
          setTurns(prev =>
            prev.map(t => (t.id === assistantId ? { ...t, content: t.content + delta } : t)),
          );
        },
      });

      setTurns(prev =>
        prev.map(t => (t.id === assistantId ? { ...t, content: fullReply || t.content, streaming: false } : t)),
      );

      const parsed = parsePelorusAiResponse(fullReply);
      const firstRoute = parsed.actions.find((a): a is ProposeRouteAction => a.action === "propose_route");
      if (firstRoute) {
        onPreviewProposal(firstRoute);
      }
    } catch (err) {
      if (!ctrl.signal.aborted) {
        const msg = err instanceof Error ? err.message : "Pelorus AI request failed";
        setChatError(msg);
      }
      setTurns(prev =>
        prev.map(t => (t.id === assistantId ? { ...t, streaming: false } : t)),
      );
    } finally {
      setStreaming(false);
      setStreamStatus(null);
      abortRef.current = null;
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  const renderActionCard = (action: PelorusAiAction, key: string) => {
    const committed = Boolean(committedActionKeys[key]);

    if (action.action === "propose_route") {
      const knots = action.vessel?.cruiseKnots ?? state.vessel.cruiseKnots;
      const fuel = action.vessel?.fuelLph ?? state.vessel.fuelLph;
      const sum = computeRouteSummary(action.waypoints, knots, fuel);
      const isPreviewing = previewProposal === action;

      return (
        <div key={key} className={`ai-proposal-card${isPreviewing ? " previewing" : ""}`}>
          <div className="ai-prop-head">
            <span className="ai-prop-badge">ROUTE PROPOSAL</span>
            <code>
              {action.waypoints.length} wps · {sum.totalNm.toFixed(1)} NM · {formatDurationHours(sum.totalHours)}
            </code>
          </div>
          <strong>{action.title}</strong>
          {action.rationale && <p>{action.rationale}</p>}
          <ol className="ai-prop-wps">
            {action.waypoints.map((wp, idx) => (
              <li key={wp.id}>
                <span>{idx + 1}.</span> {wp.name} <small>({wp.kind})</small>
              </li>
            ))}
          </ol>
          <div className="ai-prop-actions">
            <button
              type="button"
              className={`compact-btn${isPreviewing ? " accent" : ""}`}
              onClick={() => onPreviewProposal(isPreviewing ? null : action)}
            >
              {isPreviewing ? "Hide Ghost" : "Preview on Chart"}
            </button>
            <button
              type="button"
              className="compact-btn primary"
              disabled={committed}
              onClick={async () => {
                await onCommitRouteProposal(action, false);
                setCommittedActionKeys(prev => ({ ...prev, [key]: true }));
                onPreviewProposal(null);
              }}
            >
              {committed ? "Committed ✓" : "Commit to Voyage"}
            </button>
            <button
              type="button"
              className="compact-btn"
              onClick={async () => {
                await onCommitRouteProposal(action, true);
                onPreviewProposal(null);
              }}
            >
              New Voyage
            </button>
          </div>
        </div>
      );
    }

    if (action.action === "add_hazards") {
      return (
        <div key={key} className="ai-proposal-card">
          <div className="ai-prop-head">
            <span className="ai-prop-badge warn">HAZARD PROPOSAL</span>
            <code>{action.hazards.length} pin(s)</code>
          </div>
          <strong>{action.title}</strong>
          {action.rationale && <p>{action.rationale}</p>}
          <div className="ai-prop-actions">
            <button
              type="button"
              className="compact-btn primary"
              disabled={committed}
              onClick={async () => {
                await onCommitHazardsProposal(action);
                setCommittedActionKeys(prev => ({ ...prev, [key]: true }));
              }}
            >
              {committed ? "Added ✓" : "Commit Hazard Pins"}
            </button>
          </div>
        </div>
      );
    }

    if (action.action === "add_spots") {
      return (
        <div key={key} className="ai-proposal-card">
          <div className="ai-prop-head">
            <span className="ai-prop-badge spots">SPOTS PROPOSAL</span>
            <code>{action.spots.length} spot(s)</code>
          </div>
          <strong>{action.title}</strong>
          {action.rationale && <p>{action.rationale}</p>}
          <ol className="ai-prop-wps">
            {action.spots.map((s, idx) => (
              <li key={s.id}>
                <span>{idx + 1}.</span> {s.name} <small>({s.category} · {s.depthHint})</small>
              </li>
            ))}
          </ol>
          <div className="ai-prop-actions">
            <button
              type="button"
              className="compact-btn primary"
              disabled={committed}
              onClick={async () => {
                await onCommitSpotsProposal(action);
                setCommittedActionKeys(prev => ({ ...prev, [key]: true }));
              }}
            >
              {committed ? "Saved to My Spots ✓" : "Save to My Spots"}
            </button>
          </div>
        </div>
      );
    }

    return (
      <div key={key} className="ai-proposal-card">
        <div className="ai-prop-head">
          <span className="ai-prop-badge">CHART VIEW</span>
        </div>
        <strong>{action.title}</strong>
        <div className="ai-prop-actions">
          <button type="button" className="compact-btn accent" onClick={() => onFlyTo(action)}>
            Fly Chart Here
          </button>
        </div>
      </div>
    );
  };

  if (!aiEnabled) {
    return (
      <div className="ai-panel" data-testid="pelorus-ai-panel">
        <div className="ai-hosted-gate">
          <span className="ai-prop-badge spots">LOCAL FEATURE</span>
          <h3>Pelorus AI Runs Locally</h3>
          <p>
            Public web sessions are account-free and never run server-side LLM calls. Download Pelorus locally to
            connect <strong>Local Ollama (100% free offline on the boat)</strong>, <strong>Antigravity</strong>, or
            your own OpenAI-compatible API key—while automatically syncing this server's verified anchorages &amp; boat
            ramps.
          </p>
          {onOpenDownloadLocal && (
            <button type="button" className="primary-btn" onClick={onOpenDownloadLocal}>
              ⬇ Download Pelorus Local
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="ai-panel" data-testid="pelorus-ai-panel">
      {/* Harness & Model Bar (Piton-style multi-harness selector) */}
      <div className="ai-harness-bar">
        <div className="ai-harness-top">
          <span className={`ai-live-dot ${activeHarnessInfo?.available ? "on" : "off"}`} />
          <strong>Pelorus AI</strong>
          <small className="ai-context-chip" title="Frozen voyage, Panama spots & live weather attached each turn">
            {state.waypoints.length} wps · {liveWeather.length > 0 ? "wx live" : `${43 + extraSpots.length} spots`}
          </small>
          {turns.length > 0 && (
            <button
              type="button"
              className="tiny-icon-btn"
              onClick={() => {
                setTurns([]);
                onPreviewProposal(null);
              }}
              title="Clear conversation"
            >
              Clear
            </button>
          )}
        </div>

        {statusLoading ? (
          <div className="muted-hint">Discovering Antigravity &amp; local Ollama harnesses…</div>
        ) : statusError ? (
          <div className="inline-error">{statusError}</div>
        ) : (
          <div className="ai-select-row">
            <select
              aria-label="AI Harness"
              value={selectedHarness}
              onChange={e => handleHarnessChange(e.target.value as AiHarnessId)}
            >
              {harnesses.map(h => (
                <option key={h.id} value={h.id} disabled={!h.available}>
                  {h.label}
                  {!h.available ? " (unavailable)" : ""}
                </option>
              ))}
            </select>
            {activeHarnessInfo && activeHarnessInfo.models.length > 0 && (
              <select
                aria-label="AI Model"
                value={selectedModel}
                onChange={e => setSelectedModel(e.target.value)}
              >
                {activeHarnessInfo.models.map(m => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
      </div>

      {/* Conversation Transcript */}
      <div ref={scrollRef} className="ai-transcript">
        {turns.length === 0 ? (
          <div className="ai-empty">
            <p>
              Ask <strong>Pelorus AI</strong> about Panama boat ramps, San Blas anchorages, tide windows, or have it
              plot a water-safe route you can preview on the chart before committing.
            </p>
            <div className="ai-quick-prompts">
              {QUICK_PROMPTS.map(prompt => (
                <button
                  key={prompt}
                  type="button"
                  className="ai-quick-btn"
                  disabled={!activeHarnessInfo?.available || streaming}
                  onClick={() => void sendMessage(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          turns.map(turn => {
            const parsed =
              turn.role === "assistant" && !turn.streaming
                ? parsePelorusAiResponse(turn.content)
                : { cleanMarkdown: turn.content, actions: [] };

            return (
              <div key={turn.id} className={`ai-msg role-${turn.role}`}>
                <div className="ai-msg-meta">
                  <span>{turn.role === "user" ? "YOU" : "PELORUS AI"}</span>
                  {turn.harnessLabel && <small>{turn.harnessLabel}</small>}
                </div>
                <div className="ai-msg-body">
                  {parsed.cleanMarkdown || (turn.streaming ? streamStatus || "Thinking…" : "")}
                </div>
                {parsed.actions.map((act, idx) => renderActionCard(act, `${turn.id}-${idx}`))}
              </div>
            );
          })
        )}

        {streamStatus && streaming && <div className="ai-stream-status">{streamStatus}</div>}
        {chatError && (
          <div className="inline-error" role="alert">
            {chatError}
          </div>
        )}
      </div>

      {/* Composer */}
      <form
        className="ai-composer"
        onSubmit={e => {
          e.preventDefault();
          void sendMessage();
        }}
      >
        <textarea
          rows={2}
          value={draft}
          placeholder="Ask Pelorus AI to plan a route, check a ramp, or find San Blas anchorages…"
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void sendMessage();
            }
          }}
        />
        <div className="ai-composer-actions">
          <small>Proposal-only · human commits revision</small>
          {streaming ? (
            <button type="button" className="compact-btn danger" onClick={handleStop}>
              Stop
            </button>
          ) : (
            <button
              type="submit"
              className="compact-btn primary"
              disabled={!draft.trim() || !activeHarnessInfo?.available}
            >
              Send ↵
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
