import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "@/api/client";
import { parseFilters } from "@/lib/filters";

describe("Leads honours the hour brush", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends hours=18-22 to the API with the other filters", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ leads: [], total: 0, facets: { zone: {}, segment: {}, tier: {}, status: {} } }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    await api.leads(parseFilters(new URLSearchParams("hours=18-22&segment=net_new&tab=ignored")));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toBe("/api/leads?segment=net_new&hours=18-22");
  });

  it("does not send a broken hours value", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ leads: [], total: 0, facets: { zone: {}, segment: {}, tier: {}, status: {} } }), { headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetch);
    await api.leads(parseFilters(new URLSearchParams("hours=22-18")));
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toBe("/api/leads");
  });
});
