/**
 * Same-origin local AI relay middleware for Pelorus AI (modeled after Piton's harness architecture).
 * Supports:
 *   1. Antigravity CLI (`agy --output-format stream-json`, conversation-only permissions)
 *   2. Local Ollama (`http://127.0.0.1:11434/api/chat`, 100% free & offline)
 *   3. Direct OpenAI-compatible API (`PELORUS_AI_URL` + `PELORUS_AI_KEY` env vars)
 *
 * Strictly advisory: never mutates files, git, or voyage custody. Browser VoyageApplication
 * remains the sole commit authority after human approval.
 */

import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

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

interface ChatRequestBody {
  readonly harness: AiHarnessId;
  readonly model?: string;
  readonly systemPrompt: string;
  readonly messages: readonly { readonly role: "user" | "assistant"; readonly content: string }[];
}

function findAgyBin(): string | null {
  const candidates = [
    process.env.PELORUS_AGY_BIN,
    join(homedir(), ".local", "bin", "agy"),
    "/usr/local/bin/agy",
    "/usr/bin/agy",
  ].filter((x): x is string => Boolean(x));
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

const DEFAULT_AGY_MODELS = [
  { id: "gemini-4-carbon-low", label: "Gemini 4 Carbon (Fast)" },
  { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Balanced)" },
  { id: "gemini-4-neon-high", label: "Gemini 4 Neon (Deep)" },
  { id: "gemini-4-hydrogen-medium", label: "Gemini 4 Hydrogen" },
];

async function inspectAntigravity(): Promise<AiHarnessInfo> {
  const bin = findAgyBin();
  if (!bin) {
    return {
      id: "antigravity",
      label: "Antigravity (agy)",
      available: false,
      offlineCapable: false,
      models: DEFAULT_AGY_MODELS,
      defaultModel: DEFAULT_AGY_MODELS[0].id,
      reason: "agy CLI not found on host",
    };
  }
  let models = DEFAULT_AGY_MODELS;
  try {
    const { stdout } = await execFileAsync(bin, ["models"], { timeout: 5000 });
    const parsed: { id: string; label: string }[] = [];
    for (const rawLine of stdout.split("\n")) {
      const line = rawLine.trim();
      const match = /^([a-z0-9][a-z0-9._-]+)\s{2,}(.+)$/i.exec(line);
      if (match) parsed.push({ id: match[1], label: match[2].trim() });
    }
    if (parsed.length > 0) models = parsed;
  } catch {
    // Use curated defaults if `agy models` is slow or unavailable
  }
  const preferred =
    models.find(m => m.id === "gemini-4-carbon-low")?.id ??
    models.find(m => m.id === "gemini-4-neon-medium")?.id ??
    models[0].id;
  return {
    id: "antigravity",
    label: "Antigravity (agy)",
    available: true,
    offlineCapable: false,
    models,
    defaultModel: preferred,
  };
}

async function inspectOllama(): Promise<AiHarnessInfo> {
  const baseUrl = (process.env.PELORUS_OLLAMA_URL ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    const res = await fetch(`${baseUrl}/api/tags`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    const models = (data.models ?? [])
      .map(m => m.name?.trim())
      .filter((x): x is string => Boolean(x))
      .map(id => ({ id, label: id }));
    if (models.length === 0) {
      return {
        id: "ollama",
        label: "Local Ollama (Offline)",
        available: false,
        offlineCapable: true,
        models: [],
        defaultModel: "",
        reason: "Ollama is running but no models are pulled",
      };
    }
    const preferred =
      models.find(m => m.id.startsWith("qwen3.5:9b"))?.id ??
      models.find(m => m.id.startsWith("gemma4"))?.id ??
      models.find(m => m.id.startsWith("qwen3.5:4b"))?.id ??
      models[0].id;
    return {
      id: "ollama",
      label: "Local Ollama (Offline)",
      available: true,
      offlineCapable: true,
      models,
      defaultModel: preferred,
    };
  } catch {
    return {
      id: "ollama",
      label: "Local Ollama (Offline)",
      available: false,
      offlineCapable: true,
      models: [],
      defaultModel: "",
      reason: `Ollama not reachable at ${baseUrl}`,
    };
  }
}

function inspectDirectApi(): AiHarnessInfo {
  const baseUrl = (process.env.PELORUS_AI_URL ?? "").trim();
  const apiKey = (process.env.PELORUS_AI_KEY ?? "").trim();
  const models = (process.env.PELORUS_AI_MODELS ?? "gpt-4.1-mini,gpt-4.1,claude-sonnet-4-6")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean)
    .map(id => ({ id, label: id }));
  const available = Boolean(baseUrl && apiKey);
  return {
    id: "direct-api",
    label: "Direct API (OpenAI-compat)",
    available,
    offlineCapable: false,
    models,
    defaultModel: models[0]?.id ?? "gpt-4.1-mini",
    ...(available ? {} : { reason: "Set PELORUS_AI_URL and PELORUS_AI_KEY env vars" }),
  };
}

function sendSse(res: ServerResponse, event: string, payload: unknown): void {
  if (res.writableEnded) return;
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 512 * 1024) throw new Error("Request body exceeds 512 KB");
    chunks.push(buf);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function streamAntigravityTurn(
  body: ChatRequestBody,
  res: ServerResponse,
  signal: AbortSignal,
): Promise<void> {
  const bin = findAgyBin();
  if (!bin) throw new Error("Antigravity CLI (agy) not found");

  // Compose bounded conversation transcript for stateless single-turn advisory call
  const transcript = body.messages
    .slice(-10)
    .map(m => `${m.role === "user" ? "USER" : "PELORUS AI"}:\n${m.content}`)
    .join("\n\n");
  const fullPrompt = `${body.systemPrompt}\n\n--- CONVERSATION ---\n${transcript}\n\nRespond directly as Pelorus AI. Do NOT invoke filesystem or shell tools.`;

  const args = [
    "--output-format",
    "stream-json",
    "--disable-slash-commands",
    "--settings",
    '{"permissions":{"allow":[]}}',
    ...(body.model ? ["--model", body.model] : []),
    "-p",
    fullPrompt,
  ];

  sendSse(res, "status", { status: `Streaming via Antigravity (${body.model || "default"})…` });

  await new Promise<void>((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let buffer = "";
    let streamed = "";
    let finalResponse = "";
    let stderrText = "";

    const onAbort = () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    };
    signal.addEventListener("abort", onAbort, { once: true });

    const timeout = setTimeout(() => {
      onAbort();
      reject(new Error("Antigravity turn timed out after 90s"));
    }, 90_000);

    child.stdout.on("data", chunk => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        try {
          const obj = JSON.parse(line) as Record<string, unknown>;
          if (obj.event === "step_update" && obj.step_update && typeof obj.step_update === "object") {
            const su = obj.step_update as Record<string, unknown>;
            if (su.step_type === "agent_response" && typeof su.text_delta === "string" && su.text_delta) {
              streamed += su.text_delta;
              sendSse(res, "delta", { delta: su.text_delta });
            }
          } else if (obj.event === "result" && obj.result && typeof obj.result === "object") {
            const r = obj.result as Record<string, unknown>;
            if (typeof r.response === "string") finalResponse = r.response;
          }
        } catch {
          // Ignore non-JSON log lines
        }
      }
    });

    child.stderr.on("data", chunk => {
      stderrText += chunk.toString("utf8").slice(0, 600);
    });

    child.on("error", err => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      reject(err);
    });

    child.on("close", code => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      const text = (finalResponse || streamed).trim();
      if (signal.aborted) {
        resolve();
        return;
      }
      if (!text && code !== 0) {
        reject(new Error(stderrText.trim() || `agy exited with code ${code}`));
        return;
      }
      if (finalResponse && !streamed) {
        sendSse(res, "delta", { delta: finalResponse });
      }
      sendSse(res, "done", { text, harness: "antigravity", model: body.model || "default" });
      resolve();
    });
  });
}

async function streamOllamaTurn(
  body: ChatRequestBody,
  res: ServerResponse,
  signal: AbortSignal,
): Promise<void> {
  const baseUrl = (process.env.PELORUS_OLLAMA_URL ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
  const model = body.model || "qwen3.5:9b";
  sendSse(res, "status", { status: `Loading local Ollama (${model})…` });

  const upstream = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal,
    body: JSON.stringify({
      model,
      stream: true,
      think: false,
      messages: [
        { role: "system", content: body.systemPrompt },
        ...body.messages.slice(-12),
      ],
    }),
  });

  if (!upstream.ok || !upstream.body) {
    throw new Error(`Ollama HTTP ${upstream.status}`);
  }

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let fullText = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      try {
        const obj = JSON.parse(line) as { message?: { content?: string }; done?: boolean };
        const delta = obj.message?.content ?? "";
        if (delta) {
          fullText += delta;
          sendSse(res, "delta", { delta });
        }
      } catch {
        // ignore partial lines
      }
    }
  }
  sendSse(res, "done", { text: fullText.trim(), harness: "ollama", model });
}

async function streamDirectApiTurn(
  body: ChatRequestBody,
  res: ServerResponse,
  signal: AbortSignal,
): Promise<void> {
  const baseUrl = (process.env.PELORUS_AI_URL ?? "").replace(/\/+$/, "");
  const apiKey = (process.env.PELORUS_AI_KEY ?? "").trim();
  if (!baseUrl || !apiKey) throw new Error("Direct API not configured (set PELORUS_AI_URL & PELORUS_AI_KEY)");
  const model = body.model || "gpt-4.1-mini";
  sendSse(res, "status", { status: `Streaming via Direct API (${model})…` });

  const upstream = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    signal,
    body: JSON.stringify({
      model,
      stream: true,
      messages: [
        { role: "system", content: body.systemPrompt },
        ...body.messages.slice(-12),
      ],
    }),
  });
  if (!upstream.ok || !upstream.body) {
    throw new Error(`Direct API HTTP ${upstream.status}`);
  }
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let fullText = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith("data:")) continue;
      const dataStr = line.slice(5).trim();
      if (dataStr === "[DONE]") continue;
      try {
        const obj = JSON.parse(dataStr) as { choices?: Array<{ delta?: { content?: string } }> };
        const delta = obj.choices?.[0]?.delta?.content ?? "";
        if (delta) {
          fullText += delta;
          sendSse(res, "delta", { delta });
        }
      } catch {
        // ignore
      }
    }
  }
  sendSse(res, "done", { text: fullText.trim(), harness: "direct-api", model });
}

/**
 * Connect/Vite HTTP middleware handling `/api/ai/status` and `/api/ai/chat`.
 */
export function createPelorusAiMiddleware() {
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const urlPath = (req.url ?? "").split("?")[0];

    if (urlPath === "/api/ai/status" && req.method === "GET") {
      const [antigravity, ollama] = await Promise.all([inspectAntigravity(), inspectOllama()]);
      const directApi = inspectDirectApi();
      const harnesses: AiHarnessInfo[] = [antigravity, ollama, directApi];
      const recommended =
        harnesses.find(h => h.id === "antigravity" && h.available)?.id ??
        harnesses.find(h => h.id === "ollama" && h.available)?.id ??
        harnesses.find(h => h.available)?.id ??
        "ollama";
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true, recommended, harnesses }));
      return;
    }

    if (urlPath === "/api/ai/chat" && req.method === "POST") {
      let body: ChatRequestBody;
      try {
        body = (await readJsonBody(req)) as ChatRequestBody;
        if (!body || !Array.isArray(body.messages) || typeof body.systemPrompt !== "string") {
          throw new Error("Invalid chat request payload");
        }
      } catch (err) {
        res.statusCode = 400;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: err instanceof Error ? err.message : "Bad request" }));
        return;
      }

      res.statusCode = 200;
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");

      const ctrl = new AbortController();
      res.on("close", () => ctrl.abort());

      try {
        if (body.harness === "antigravity") {
          await streamAntigravityTurn(body, res, ctrl.signal);
        } else if (body.harness === "direct-api") {
          await streamDirectApiTurn(body, res, ctrl.signal);
        } else {
          await streamOllamaTurn(body, res, ctrl.signal);
        }
      } catch (err) {
        if (!ctrl.signal.aborted) {
          sendSse(res, "error", { error: err instanceof Error ? err.message : "Pelorus AI error" });
        }
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    next();
  };
}
