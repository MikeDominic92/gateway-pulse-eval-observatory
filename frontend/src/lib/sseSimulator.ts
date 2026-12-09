// Live chunked text/event-stream simulator.
// Builds a seeded (mulberry32) byte-accurate SSE body, serves it through a real
// `new Response(new ReadableStream(...))`, and consumes it with the same reader path a live
// `fetch()` stream would use: response.body.getReader() -> TextDecoder({ stream: true })
// -> WhatwgSseParser. eventsource-parser@4.1.3 is fed the identical decoded text as an
// independent oracle, and every run reports whether both parsers agreed event for event.
import { createParser } from "eventsource-parser";
import { WhatwgSseParser, type SseEvent } from "./sseParser";
import { mulberry32, percentile, round } from "./stats";
import type { CircuitState, ProviderId } from "./types";

export interface Knobs {
  utf8Split: boolean;
  midStreamError: boolean;
  doneNoSpace: boolean;
  upstream429: boolean;
  truncatedEof: boolean;
}

export const DEFAULT_KNOBS: Knobs = {
  utf8Split: false,
  midStreamError: false,
  doneNoSpace: false,
  upstream429: false,
  truncatedEof: false,
};

export const KNOB_META: Array<{ key: keyof Knobs; label: string; hint: string }> = [
  { key: "utf8Split", label: "Mid-UTF-8 Byte Split", hint: "Chunk boundaries cut multi-byte glyphs in half" },
  { key: "midStreamError", label: "OpenRouter HTTP 200 Mid-Stream Error", hint: "finish_reason \"error\" after the first token" },
  { key: "doneNoSpace", label: "Cloudflare data:[DONE] No-Space Trap", hint: "Terminal frame sent as data:[DONE]" },
  { key: "upstream429", label: "Upstream 429 + Retry-After", hint: "Primary lane rejects before the first byte" },
  { key: "truncatedEof", label: "Truncated EOF (No Blank Line)", hint: "Body ends mid-event; : ping keepalives" },
];

export function isKnobs(v: unknown): v is Knobs {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return KNOB_META.every((k) => typeof o[k.key] === "boolean");
}

export interface Lane {
  id: ProviderId;
  glyph: string;
  costPer1m: number;
  circuit: CircuitState;
}

export interface RunConfig {
  seed: number;
  knobs: Knobs;
  ceiling: number;
  lanes: Lane[];
  phrase: string[];
  model: string;
  /** Multiplier on simulated network delays (1 = realtime demo pacing). */
  pace?: number;
}

export type FrameKind = "http" | "gateway" | "data" | "comment" | "done" | "error" | "discarded";

export interface FrameRow {
  seq: number;
  atMs: number;
  gapMs: number | null;
  attempt: number;
  provider: string;
  kind: FrameKind;
  text: string;
  bytes: number;
}

export type Outcome = "completed" | "failover_completed" | "failover_blocked" | "cost_blocked" | "truncated";
export type Layer = "CLIENT" | "GATEWAY" | "UPSTREAM" | "NONE";

export interface RunResult {
  id: string;
  seed: number;
  knobs: Knobs;
  ceiling: number;
  startedAt: string;
  outcome: Outcome;
  verdict: Layer;
  verdictReason: string;
  servedBy: string | null;
  attempts: number;
  ttftMs: number | null;
  gapP50Ms: number | null;
  gapP95Ms: number | null;
  tokPerSec: number | null;
  tokens: number;
  chunks: number;
  bytes: number;
  splitGlyphChunks: number;
  replacementChars: number;
  naiveReplacementChars: number;
  oracleMatch: boolean;
  oracleEvents: number;
  parserEvents: number;
  doneNoSpace: boolean;
  discardedTrailing: string | null;
  maxQuietMs: number;
  text: string;
  frames: FrameRow[];
  badges: string[];
}

const enc = new TextEncoder();
const GLYPHS = [" café", " naïve", " 東京", " \u{1F642}", " µs", " Ω"];

interface Chunk {
  bytes: Uint8Array;
  delayMs: number;
}

function frameText(id: number, content: string, finish: string | null, extra = ""): string {
  const payload = { id: `gen-${id}`, choices: [{ index: 0, delta: { content }, finish_reason: finish }] };
  const json = JSON.stringify(payload);
  return `id: ${id}\ndata: ${extra ? json.slice(0, -1) + "," + extra + "}" : json}\n\n`;
}

/** Split a frame's bytes so at least one boundary lands inside a multi-byte UTF-8 sequence. */
function splitInsideGlyph(bytes: Uint8Array, rng: () => number): Uint8Array[] {
  const leads: number[] = [];
  for (let i = 0; i < bytes.length; i += 1) if (bytes[i] >= 0xc0) leads.push(i);
  if (leads.length === 0) {
    const cut = 4 + Math.floor(rng() * Math.max(1, bytes.length - 8));
    return [bytes.slice(0, cut), bytes.slice(cut)];
  }
  const lead = leads[Math.floor(rng() * leads.length)];
  const cut = lead + 1;
  return [bytes.slice(0, cut), bytes.slice(cut)];
}

/** Build the upstream SSE body for the serving attempt as timed byte chunks. */
export function buildBody(cfg: RunConfig, rng: () => number): { chunks: Chunk[]; splitGlyphChunks: number; quietMs: number } {
  const { knobs, phrase } = cfg;
  const pace = cfg.pace ?? 1;
  const words = [phrase[0], GLYPHS[Math.floor(rng() * 3)], ...phrase.slice(1), GLYPHS[3 + Math.floor(rng() * 3)]];
  const frames: string[] = [];
  if (knobs.truncatedEof) frames.push(": ping\n\n");
  let id = 1;
  let stopAt = words.length;
  if (knobs.midStreamError) stopAt = 2;
  for (let i = 0; i < stopAt; i += 1) frames.push(frameText(id++, words[i], null));
  if (knobs.midStreamError) {
    frames.push(frameText(id++, "", "error", '"error":{"code":502,"message":"upstream provider reset the stream"}'));
  } else if (knobs.truncatedEof) {
    frames.push(": ping\n\n");
    frames.push(`id: ${id}\ndata: {"id":"gen-${id}","choices":[{"index":0,"delta":{"content":" tail"`);
  } else {
    frames.push(`id: ${id++}\ndata: {"id":"gen-${id - 1}","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"completion_tokens":${words.length}}}\n\n`);
    frames.push(knobs.doneNoSpace ? "data:[DONE]\n\n" : "data: [DONE]\n\n");
  }
  const chunks: Chunk[] = [];
  let splitGlyphChunks = 0;
  frames.forEach((f, i) => {
    const delay = (i === 0 ? 140 + rng() * 120 : 22 + rng() * 38) * pace;
    const bytes = enc.encode(f);
    const multibyte = bytes.some((b) => b >= 0x80);
    if (knobs.utf8Split && multibyte) {
      const [a, b] = splitInsideGlyph(bytes, rng);
      chunks.push({ bytes: a, delayMs: delay });
      chunks.push({ bytes: b, delayMs: 6 * pace });
      splitGlyphChunks += 1;
    } else {
      chunks.push({ bytes, delayMs: delay });
    }
  });
  // Modeled keepalive cadence: with `: ping` every 15 s the longest silent window stays
  // far below a 60 s Nginx proxy_read_timeout and a 100 s edge idle timeout.
  const quietMs = knobs.truncatedEof ? 15000 : 0;
  return { chunks, splitGlyphChunks, quietMs };
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ms <= 0 || signal?.aborted) return resolve();
    const t = window.setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      window.clearTimeout(t);
      resolve();
    });
  });

function streamFrom(chunks: Chunk[], signal?: AbortSignal): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (signal?.aborted || i >= chunks.length) {
        controller.close();
        return;
      }
      const c = chunks[i++];
      await sleep(c.delayMs, signal);
      controller.enqueue(c.bytes);
    },
  });
}

export function countReplacement(text: string): number {
  let n = 0;
  for (const ch of text) if (ch === "�") n += 1;
  return n;
}

function contentOf(e: SseEvent): { content: string; finish: string | null; error: string | null } | null {
  try {
    const j = JSON.parse(e.data) as {
      choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
      error?: { message?: string; code?: number };
    };
    const c = j.choices?.[0];
    return {
      content: c?.delta?.content ?? "",
      finish: c?.finish_reason ?? null,
      error: j.error ? `${j.error.code ?? ""} ${j.error.message ?? ""}`.trim() : null,
    };
  } catch {
    return null;
  }
}

/** Execute one seeded run, streaming rows to `onFrame` as they are observed. */
export async function runStream(cfg: RunConfig, onFrame: (row: FrameRow) => void, signal?: AbortSignal): Promise<RunResult> {
  const rng = mulberry32(cfg.seed);
  const pace = cfg.pace ?? 1;
  const t0 = performance.now();
  const frames: FrameRow[] = [];
  let seq = 0;
  let lastAt: number | null = null;
  const emit = (attempt: number, provider: string, kind: FrameKind, text: string, bytes = 0) => {
    const atMs = round(performance.now() - t0, 1);
    const row: FrameRow = { seq: ++seq, atMs, gapMs: lastAt === null ? null : round(atMs - lastAt, 1), attempt, provider, kind, text, bytes };
    lastAt = atMs;
    frames.push(row);
    onFrame(row);
  };
  const badges: string[] = [];
  const events: SseEvent[] = [];
  const oracle: string[] = [];
  const st = {
    text: "",
    tokens: 0,
    bytes: 0,
    chunks: 0,
    naive: 0,
    replacement: 0,
    oracleMatch: true,
    discarded: null as string | null,
    doneNoSpace: false,
    splitGlyphChunks: 0,
    quietMs: 0,
  };
  const [primary, ...rest] = cfg.lanes;
  const glyph = (l: Lane) => `${l.glyph} ${l.id.replace("provider-", "")}`;
  emit(0, "gateway", "gateway", `cost guard armed: ceiling $${cfg.ceiling.toFixed(2)}/1M · route ${cfg.lanes.map((l) => l.glyph).join(" → ")}`);

  let lane = primary;
  let attempts = 1;
  if (!cfg.knobs.upstream429 && primary.circuit === "open") {
    const alt = rest.find((l) => l.circuit !== "open" && l.costPer1m <= cfg.ceiling);
    if (alt) {
      emit(0, "gateway", "gateway", `breaker ${primary.glyph} open: routing straight to ${alt.glyph} ($${alt.costPer1m.toFixed(2)}/1M)`);
      lane = alt;
    }
  }
  if (cfg.knobs.upstream429) {
    await sleep((40 + rng() * 30) * pace, signal);
    emit(1, glyph(primary), "http", "HTTP/1.1 429 Too Many Requests · retry-after: 2 · x-ratelimit-remaining: 0");
    emit(1, "gateway", "gateway", `Retry-After 2 s honored: ${primary.glyph} parked · breaker ${primary.glyph} closed → open`);
    badges.push(`BREAKER ${primary.glyph} OPEN`);
    const candidate = rest.find((l) => l.circuit !== "open" && l.costPer1m <= cfg.ceiling);
    if (!candidate) {
      emit(1, "gateway", "error", `COST GUARD BLOCK: no healthy lane at or under $${cfg.ceiling.toFixed(2)}/1M · client receives 429 + Retry-After: 2`);
      badges.push("COST GUARD BLOCK");
      return finish("cost_blocked", "UPSTREAM", `Upstream ${primary.glyph} returned 429 and every failover lane is above the $${cfg.ceiling.toFixed(2)}/1M ceiling.`, null, null);
    }
    emit(1, "gateway", "gateway", `failover pre-first-token → ${candidate.glyph} ($${candidate.costPer1m.toFixed(2)}/1M ≤ $${cfg.ceiling.toFixed(2)}/1M)`);
    badges.push(`FAILOVER ${primary.glyph} → ${candidate.glyph}`);
    lane = candidate;
    attempts = 2;
  }

  const attempt = attempts;
  const who = glyph(lane);
  const { chunks, splitGlyphChunks, quietMs } = buildBody(cfg, rng);
  st.chunks = chunks.length;
  st.splitGlyphChunks = splitGlyphChunks;
  st.quietMs = quietMs;
  const response = new Response(streamFrom(chunks, signal), {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-served-by": lane.id },
  });
  emit(attempt, who, "http", `HTTP/1.1 ${response.status} OK · ${response.headers.get("content-type")}`);

  let firstTokenAt: number | null = null;
  let lastTokenAt: number | null = null;
  const tokenTimes: number[] = [];
  let midError = false;
  let sawDone = false;
  const parser = new WhatwgSseParser({
    onComment: (c) => emit(attempt, who, "comment", `: ${c}`),
    onEvent: (e) => {
      events.push(e);
      if (e.data === "[DONE]") {
        sawDone = true;
        if (e.noSpace) st.doneNoSpace = true;
        emit(attempt, who, "done", e.raw);
        return;
      }
      const c = contentOf(e);
      if (c?.finish === "error") {
        midError = true;
        emit(attempt, who, "error", e.raw);
        return;
      }
      if (c && c.content) {
        const now = performance.now() - t0;
        st.tokens += 1;
        st.text += c.content;
        tokenTimes.push(now);
        firstTokenAt ??= now;
        lastTokenAt = now;
      }
      emit(attempt, who, "data", e.raw);
    },
  });
  const oracleParser = createParser({ onEvent: (e) => oracle.push(e.data) });
  const decoder = new TextDecoder("utf-8");
  let decodedAll = "";
  const reader = response.body!.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    st.bytes += value.byteLength;
    st.naive += countReplacement(new TextDecoder("utf-8").decode(value));
    const piece = decoder.decode(value, { stream: true });
    decodedAll += piece;
    parser.feed(piece);
    oracleParser.feed(piece);
  }
  const tail = decoder.decode();
  if (tail) {
    decodedAll += tail;
    parser.feed(tail);
    oracleParser.feed(tail);
  }
  const { discarded } = parser.end();
  st.discarded = discarded;
  if (discarded) emit(attempt, who, "discarded", `discarded at EOF (no blank line): ${discarded}`);
  st.replacement = countReplacement(decodedAll);
  st.oracleMatch = oracle.length === events.length && oracle.every((d, i) => d === events[i].data);
  if (splitGlyphChunks) badges.push(`UTF-8 SPLIT ×${splitGlyphChunks} · ${st.replacement} U+FFFD`);
  const tokens = st.tokens;
  const doneNoSpace = st.doneNoSpace;

  const gaps = tokenTimes.slice(1).map((t, i) => t - tokenTimes[i]).sort((a, b) => a - b);
  const metrics = {
    ttft: firstTokenAt === null ? null : round(firstTokenAt, 1),
    p50: gaps.length ? round(percentile(gaps, 0.5), 1) : null,
    p95: gaps.length ? round(percentile(gaps, 0.95), 1) : null,
    tps: firstTokenAt !== null && lastTokenAt !== null && lastTokenAt > firstTokenAt ? round((st.tokens - 1) / ((lastTokenAt - firstTokenAt) / 1000), 1) : null,
  };

  if (midError) {
    emit(attempt, "gateway", "gateway", `FAILOVER BLOCKED (POST-FIRST-TOKEN): ${tokens} token${tokens === 1 ? "" : "s"} already flushed to the client; a retry on another lane would duplicate output and bill twice`);
    badges.push("FAILOVER BLOCKED (POST-FIRST-TOKEN)");
    return finish("failover_blocked", "UPSTREAM", `HTTP 200 stream from ${lane.glyph} ended with finish_reason "error" after the first token. Surface the error; do not fail over.`, metrics, who);
  }
  if (doneNoSpace) {
    emit(attempt, "gateway", "gateway", "data:[DONE] parsed per WHATWG §9.2 (the space after the colon is optional); a startsWith(\"data: \") log shipper drops this terminal frame");
    badges.push("[DONE] NO-SPACE · TELEMETRY DROP RISK");
  }
  if (discarded || (!sawDone && cfg.knobs.truncatedEof)) {
    emit(attempt, "gateway", "gateway", `truncated EOF: 1 incomplete trailing event discarded · keepalive quiet window ${(quietMs / 1000).toFixed(0)} s vs 60 s Nginx / 100 s edge: safe`);
    badges.push("TRUNCATED EOF · TRAILING FRAME DISCARDED");
    return finish("truncated", "GATEWAY", "Body closed without a terminating blank line or [DONE]; the partial event was discarded per §9.2. Check proxy buffering and idle timeouts on the hop that closed the socket.", metrics, who);
  }
  if (attempts > 1) {
    return finish("failover_completed", "UPSTREAM", `Upstream ${primary.glyph} 429 absorbed: failover to ${lane.glyph} happened before the first token, so the client saw one clean stream.`, metrics, who);
  }
  return finish(
    "completed",
    doneNoSpace ? "GATEWAY" : "NONE",
    doneNoSpace ? "Stream completed for the client, but the no-space terminal frame is invisible to naive log pipelines (edge rewrite)." : "Clean stream: terminal [DONE] received, zero replacement characters.",
    metrics,
    who,
  );

  function finish(
    outcome: Outcome,
    verdict: Layer,
    verdictReason: string,
    m: { ttft: number | null; p50: number | null; p95: number | null; tps: number | null } | null,
    servedBy: string | null,
  ): RunResult {
    return {
      id: `run-${cfg.seed}`,
      seed: cfg.seed,
      knobs: { ...cfg.knobs },
      ceiling: cfg.ceiling,
      startedAt: new Date().toISOString(),
      outcome,
      verdict,
      verdictReason,
      servedBy,
      attempts,
      ttftMs: m?.ttft ?? null,
      gapP50Ms: m?.p50 ?? null,
      gapP95Ms: m?.p95 ?? null,
      tokPerSec: m?.tps ?? null,
      tokens: st.tokens,
      chunks: st.chunks,
      bytes: st.bytes,
      splitGlyphChunks: st.splitGlyphChunks,
      replacementChars: st.replacement,
      naiveReplacementChars: st.naive,
      oracleMatch: st.oracleMatch,
      oracleEvents: oracle.length,
      parserEvents: events.length,
      doneNoSpace: st.doneNoSpace,
      discardedTrailing: st.discarded,
      maxQuietMs: st.quietMs,
      text: st.text,
      frames,
      badges,
    };
  }
}
