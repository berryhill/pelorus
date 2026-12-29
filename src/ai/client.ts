/**
 * Browser SSE client for the same-origin Pelorus AI relay (`/api/ai/status`, `/api/ai/chat`).
 */

export type AiHarnessId = "antigravity" | "ollama" | "direct-api";

export interface AiHarnessInfo {
  readonly id: AiHarnessId;
  readonly label: string;
  readonly available: boolean;
  readonly offlineCapable: boolean;
  readonly models: readonly { readonly id: string; readonly label: string }[];
  readonly defaultModel: string;
  readonly reason?: string;
}

export interface AiStatusResponse {
  readonly ok: boolean;
  readonly recommended: AiHarnessId;
  readonly harnesses: readonly AiHarnessInfo[];
}

export async function fetchPelorusAiStatus(signal?: AbortSignal): Promise<AiStatusResponse> {
  const res = await fetch("/api/ai/status", { signal });
  if (!res.ok) throw new Error(`AI relay status HTTP ${res.status}`);
  return (await res.json()) as AiStatusResponse;
}

export async function streamPelorusAiChat(params: {
  harness: AiHarnessId;
  model: string;
  systemPrompt: string;
  messages: readonly { readonly role: "user" | "assistant"; readonly content: string }[];
  signal: AbortSignal;
  onStatus?: (status: string) => void;
  onDelta: (delta: string) => void;
}): Promise<string> {
  const res = await fetch("/api/ai/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: params.signal,
    body: JSON.stringify({
      harness: params.harness,
      model: params.model,
      systemPrompt: params.systemPrompt,
      messages: params.messages,
    }),
  });

  if (!res.ok || !res.body) {
    let msg = `AI chat HTTP ${res.status}`;
    try {
      const errJson = (await res.json()) as { error?: string };
      if (errJson.error) msg = errJson.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let accumulated = "";
  let currentEvent = "message";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const frames = buf.split("\n\n");
    buf = frames.pop() ?? "";
    for (const frame of frames) {
      currentEvent = "message";
      let dataStr = "";
      for (const line of frame.split("\n")) {
        if (line.startsWith("event:")) currentEvent = line.slice(6).trim();
        else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(dataStr) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (currentEvent === "status" && typeof payload.status === "string") {
        params.onStatus?.(payload.status);
      } else if (currentEvent === "delta" && typeof payload.delta === "string") {
        accumulated += payload.delta;
        params.onDelta(payload.delta);
      } else if (currentEvent === "done" && typeof payload.text === "string" && payload.text) {
        if (!accumulated) {
          accumulated = payload.text;
          params.onDelta(payload.text);
        }
      } else if (currentEvent === "error") {
        throw new Error(typeof payload.error === "string" ? payload.error : "Pelorus AI stream failed");
      }
    }
  }

  return accumulated.trim();
}
