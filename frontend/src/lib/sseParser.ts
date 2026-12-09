// WHATWG HTML §9.2 "Server-sent events" event-stream interpreter.
// This is the consumer parser the simulator and the raw diagnostic both use. It is fed
// already-decoded text (TextDecoder with { stream: true } upstream) in arbitrary slices,
// buffers partial lines across feeds, and discards an incomplete trailing event at EOF,
// exactly as the spec's "end of file" rule requires.

export interface SseEvent {
  type: string;
  data: string;
  id: string;
  /** True when at least one `data:` line had no space after the colon (e.g. `data:[DONE]`). */
  noSpace: boolean;
  /** Raw field lines that made up this event, for display. */
  raw: string;
}

export interface SseParserCallbacks {
  onEvent?: (e: SseEvent) => void;
  onComment?: (text: string) => void;
  onRetry?: (ms: number) => void;
}

export interface SseEndReport {
  /** Text of the incomplete trailing event that was dropped, or null. */
  discarded: string | null;
}

export class WhatwgSseParser {
  private buf = "";
  private started = false;
  private data: string[] | null = null;
  private eventType = "";
  private lastId = "";
  private noSpace = false;
  private rawLines: string[] = [];

  private readonly cb: SseParserCallbacks;

  constructor(cb: SseParserCallbacks = {}) {
    this.cb = cb;
  }

  feed(text: string): void {
    if (!this.started) {
      this.started = true;
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    }
    this.buf += text;
    let start = 0;
    for (let i = 0; i < this.buf.length; i += 1) {
      const ch = this.buf.charCodeAt(i);
      if (ch !== 10 && ch !== 13) continue;
      if (ch === 13 && i === this.buf.length - 1) break; // CR may be the first half of CRLF
      this.line(this.buf.slice(start, i));
      if (ch === 13 && this.buf.charCodeAt(i + 1) === 10) i += 1;
      start = i + 1;
    }
    this.buf = this.buf.slice(start);
  }

  /** Signal EOF. Per §9.2 any pending (not blank-line terminated) event is discarded. */
  end(): SseEndReport {
    if (this.buf.endsWith("\r")) {
      this.line(this.buf.slice(0, -1));
      this.buf = "";
    }
    const pending = [...this.rawLines, ...(this.buf ? [this.buf] : [])].join("\n");
    this.buf = "";
    this.reset();
    return { discarded: pending ? pending : null };
  }

  private reset() {
    this.data = null;
    this.eventType = "";
    this.noSpace = false;
    this.rawLines = [];
  }

  private line(line: string) {
    if (line === "") {
      this.dispatch();
      return;
    }
    if (line.charCodeAt(0) === 58) {
      this.cb.onComment?.(line.slice(1).replace(/^ /, ""));
      return;
    }
    this.rawLines.push(line);
    const idx = line.indexOf(":");
    const field = idx === -1 ? line : line.slice(0, idx);
    let value = idx === -1 ? "" : line.slice(idx + 1);
    const spaced = value.startsWith(" ");
    if (spaced) value = value.slice(1);
    switch (field) {
      case "data":
        if (!spaced && idx !== -1) this.noSpace = true;
        (this.data ??= []).push(value);
        break;
      case "event":
        this.eventType = value;
        break;
      case "id":
        if (!value.includes("\u0000")) this.lastId = value;
        break;
      case "retry":
        if (/^\d+$/.test(value)) this.cb.onRetry?.(Number(value));
        break;
      default:
        break; // unknown fields are ignored
    }
  }

  private dispatch() {
    const raw = this.rawLines.join("\n");
    if (this.data === null) {
      this.reset();
      return;
    }
    const evt: SseEvent = { type: this.eventType || "message", data: this.data.join("\n"), id: this.lastId, noSpace: this.noSpace, raw };
    this.reset();
    this.cb.onEvent?.(evt);
  }
}

/** Parse a complete text body in one go (used by the raw diagnostic). */
export function parseAll(text: string): { events: SseEvent[]; comments: string[]; discarded: string | null } {
  const events: SseEvent[] = [];
  const comments: string[] = [];
  const p = new WhatwgSseParser({ onEvent: (e) => events.push(e), onComment: (c) => comments.push(c) });
  p.feed(text);
  const { discarded } = p.end();
  return { events, comments, discarded };
}
