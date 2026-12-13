/** Commission scrubbing on the shapes the main tests do not cover: string values, nested escapes, and non-JSON text. */
import { describe, expect, it } from "vitest";
import { SCRUBBED, scrubCommission, scrubCommissionDeep } from "./scrub";

describe("scrubCommission", () => {
  it("removes a member whose value is a string with escaped quotes, keeping the JSON valid", () => {
    const text = '{"name":"Fictional","commissionNote":"Earn \\"10%\\" here","stars":4}';
    const out = scrubCommission(text);
    expect(JSON.parse(out)).toEqual({ name: "Fictional", stars: 4 });
  });

  it("removes the first member and the comma after it", () => {
    expect(JSON.parse(scrubCommission('{"commission":12,"name":"x"}'))).toEqual({ name: "x" });
  });

  it("removes members whose values are objects and arrays, strings with brackets inside included", () => {
    const text = '{"a":1,"commissionRates":{"day":[14,"[not a bracket]"],"note":"}"},"b":2}';
    expect(JSON.parse(scrubCommission(text))).toEqual({ a: 1, b: 2 });
  });

  it("removes a member inside escaped JSON (a payload embedded in a string), deeper escapes included", () => {
    const inner = JSON.stringify({ id: 7, dayCommission: 'say \\"x\\"', ok: true });
    const outer = JSON.stringify({ payload: inner });
    const out = scrubCommission(outer);
    expect(JSON.parse(JSON.parse(out).payload)).toEqual({ id: 7, ok: true });
  });

  it("removes an escaped member whose value is an object", () => {
    const outer = JSON.stringify({ payload: JSON.stringify({ id: 7, commissionInfo: { pct: 10, label: "a \"b\"" }, ok: true }) });
    expect(JSON.parse(JSON.parse(scrubCommission(outer)).payload)).toEqual({ id: 7, ok: true });
  });

  it("neutralises a key that is not followed by a value, and the word everywhere else", () => {
    const out = scrubCommission('<p>"commission": </p> Earn 10% commission!');
    expect(out).not.toMatch(/commission/i);
    expect(out).toContain(`"${SCRUBBED}": `);
    expect(out).toContain(`Earn 10% ${SCRUBBED}!`);
  });

  it("leaves an unterminated object alone apart from the word", () => {
    const out = scrubCommission('{"commission":{"a":1');
    expect(out).not.toMatch(/commission/i);
  });

  it("does not loop on an unterminated string value", () => {
    expect(scrubCommission('{"commission":"never closed')).not.toMatch(/commission/i);
    expect(scrubCommission(JSON.stringify({ p: '{"commission":"never closed' }))).not.toMatch(/commission/i);
  });

  it("returns text without the word unchanged", () => {
    const text = '{"a":"b"}';
    expect(scrubCommission(text)).toBe(text);
  });
});

describe("scrubCommissionDeep", () => {
  it("drops commission keys at any depth and scrubs strings, keeping other values", () => {
    expect(
      scrubCommissionDeep({ a: [{ Commission: 1, b: "no commission here" }], n: 3, nil: null, ok: true }),
    ).toEqual({ a: [{ b: `no ${SCRUBBED} here` }], n: 3, nil: null, ok: true });
  });
});
