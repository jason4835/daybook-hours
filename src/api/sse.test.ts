import { describe, expect, it } from "vitest";
import { parseSse, SseParser } from "./sse";

describe("SSE parser", () => {
  it("parses named events and JSON data", () => {
    const ev = parseSse('event: delta\ndata: {"text":"Hi"}\n\nevent: done\ndata: {"outreach":{}}\n\n');
    expect(ev).toEqual([
      { event: "delta", data: '{"text":"Hi"}' },
      { event: "done", data: '{"outreach":{}}' },
    ]);
  });
  it("handles events split across arbitrary chunks, including CRLF split in half", () => {
    const text = 'event: delta\r\ndata: {"text":"a"}\r\n\r\nevent: delta\r\ndata: {"text":"b"}\r\n\r\n';
    const p = new SseParser();
    const out = [];
    for (const ch of text) out.push(...p.feed(ch));
    out.push(...p.end());
    expect(out.map((e) => JSON.parse(e.data).text)).toEqual(["a", "b"]);
  });
  it("joins multi-line data, ignores comments, defaults the event name", () => {
    expect(parseSse(": keep-alive\ndata: one\ndata: two\n\n")).toEqual([{ event: "message", data: "one\ntwo" }]);
  });
  it("flushes a final event without a trailing blank line", () => {
    expect(parseSse("event: done\ndata: x")).toEqual([{ event: "done", data: "x" }]);
  });
  it("drops events with no data", () => {
    expect(parseSse("event: ping\n\n")).toEqual([]);
  });
});
