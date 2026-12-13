import { describe, expect, it } from "vitest";
import { MemoryStore } from "../store";
import { createStringClient } from "./client";
import { scrubCommission, scrubCommissionDeep } from "./scrub";

describe("scrubCommission", () => {
  it("removes plain JSON members whose key mentions commission, keeping the JSON valid", () => {
    const json = '{"id":1,"dayCommission":14,"name":"X","commissionable":false,"fees":[{"Commission":{"a":[1,"}"]},"b":2}]}';
    const out = scrubCommission(json);
    expect(JSON.parse(out)).toEqual({ id: 1, name: "X", fees: [{ b: 2 }] });
  });

  it("removes a member that comes first, and string values", () => {
    expect(JSON.parse(scrubCommission('{"dayCommission":"14%","id":1}'))).toEqual({ id: 1 });
    expect(JSON.parse(scrubCommission('{"only_commission":null}'))).toEqual({});
  });

  it("removes backslash-escaped members inside a JS string (React flight data in HTML)", () => {
    const inner = JSON.stringify({ lon: -73.98, countrySlug: "usa", dayCommission: 14, taxes: [{ tax_type: "exclusive", commissionable: false, hotelFees: true }] });
    const html = `<script>self.__next_f.push([1,${JSON.stringify(inner)}])</script>`;
    const out = scrubCommission(html);
    expect(out).not.toMatch(/ommission/i);
    const pushed = JSON.parse(out.slice(out.indexOf("[1,") + 3, out.lastIndexOf("])")));
    expect(JSON.parse(pushed)).toEqual({ lon: -73.98, countrySlug: "usa", taxes: [{ tax_type: "exclusive", hotelFees: true }] });
  });

  it("neutralises the word anywhere else", () => {
    expect(scrubCommission('{"label":"Sorted independent of any commission."}')).toBe('{"label":"Sorted independent of any [removed]."}');
  });

  it("scrubs parsed JSON deeply", () => {
    expect(scrubCommissionDeep({ a: { dayCommission: 1, b: ["commission paid"] } })).toEqual({ a: { b: ["[removed] paid"] } });
  });
});

describe("String client cache path", () => {
  it("never stores or returns a commission field", async () => {
    const page = '<script id="__NEXT_DATA__" type="application/json">{"props":{"hotel":{"id":7,"dayCommission":14}}}</script>';
    const impl = (async () => new Response(page, { status: 200, headers: { "x-status-code": "200" } })) as typeof fetch;
    const store = new MemoryStore();
    const client = createStringClient({ fetchImpl: impl, store }, { sleep: async () => undefined });
    const res = await client.fetch({ url: "https://www.dayuse.com/hotels/x" });
    expect(res.body).toBe('<script id="__NEXT_DATA__" type="application/json">{"props":{"hotel":{"id":7}}}</script>');
    const keys = await store.list("raw/");
    expect(keys).toHaveLength(1);
    expect(JSON.stringify(await store.get(keys[0]))).not.toMatch(/ommission/i);
  });
});
