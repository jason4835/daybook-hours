/**
 * Minimal, incremental Server-Sent Events parser (WHATWG event-stream rules that matter here).
 * Feed it decoded text chunks of any size; it returns complete events. Pure; no DOM.
 */
export interface SseEvent {
  event: string;
  data: string;
  id?: string;
}

export class SseParser {
  private buffer = "";
  private dataLines: string[] = [];
  private eventName = "";
  private lastId: string | undefined;

  feed(chunk: string): SseEvent[] {
    let text = this.buffer + chunk;
    const out: SseEvent[] = [];
    // A trailing "\r" might be the first half of "\r\n" split across chunks: hold it back.
    let hold = "";
    if (text.endsWith("\r")) {
      hold = "\r";
      text = text.slice(0, -1);
    }
    // Split on any line terminator; keep the trailing partial line in the buffer.
    const lines = text.split(/\r\n|\r|\n/);
    this.buffer = (lines.pop() ?? "") + hold;
    for (const line of lines) {
      const ev = this.line(line);
      if (ev) out.push(ev);
    }
    return out;
  }

  /** Flush at end of stream: dispatches a final event that had no blank line after it. */
  end(): SseEvent[] {
    const out: SseEvent[] = [];
    const rest = this.buffer.replace(/\r$/, "");
    if (rest) {
      const ev = this.line(rest);
      this.buffer = "";
      if (ev) out.push(ev);
    }
    const last = this.dispatch();
    if (last) out.push(last);
    return out;
  }

  private line(line: string): SseEvent | null {
    if (line === "") return this.dispatch();
    if (line.startsWith(":")) return null;
    const i = line.indexOf(":");
    const field = i === -1 ? line : line.slice(0, i);
    let value = i === -1 ? "" : line.slice(i + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "data") this.dataLines.push(value);
    else if (field === "event") this.eventName = value;
    else if (field === "id") this.lastId = value;
    return null;
  }

  private dispatch(): SseEvent | null {
    if (this.dataLines.length === 0) {
      this.eventName = "";
      return null;
    }
    const ev: SseEvent = { event: this.eventName || "message", data: this.dataLines.join("\n") };
    if (this.lastId !== undefined) ev.id = this.lastId;
    this.dataLines = [];
    this.eventName = "";
    return ev;
  }
}

export function parseSse(text: string): SseEvent[] {
  const p = new SseParser();
  return [...p.feed(text), ...p.end()];
}
