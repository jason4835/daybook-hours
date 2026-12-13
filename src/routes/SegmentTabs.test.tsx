import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Segment } from "@shared/types";
import { parseFilters, PRIORITY_ZONES_VALUE, segmentTabs } from "@/lib/filters";
import { SegmentTabs } from "./Leads";

const rows = (n: Partial<Record<Segment, number>>) =>
  (Object.entries(n) as [Segment, number][]).flatMap(([segment, k]) => Array.from({ length: k }, () => ({ segment })));

describe("segment tabs", () => {
  it("shows All, Not on Nappr and On Nappr via aggregator with counts", () => {
    const tabs = segmentTabs(rows({ net_new: 202, convert_direct: 69 }), undefined);
    expect(tabs.map((t) => [t.label, t.count])).toEqual([
      ["All", 271],
      ["Not on Nappr", 202],
      ["On Nappr via aggregator", 69],
    ]);
  });
  it("adds a tab for leads with no day-use presence only when there are some or the URL asks for it", () => {
    expect(segmentTabs(rows({ net_new: 1, whitespace: 2 }), undefined)).toHaveLength(4);
    expect(segmentTabs(rows({ net_new: 1 }), "whitespace")).toHaveLength(4);
  });
  it("shows no numbers until the list has loaded", () => {
    expect(segmentTabs(undefined, undefined).every((t) => t.count === undefined)).toBe(true);
  });
  it("holds a placeholder where each count will be while the list loads, and a dash if it never arrives", () => {
    const loading = renderToStaticMarkup(<SegmentTabs value={undefined} loading onChange={() => {}} />);
    expect(loading.match(/class="skeleton/g)).toHaveLength(3);
    expect(loading).not.toContain("–");
    const failed = renderToStaticMarkup(<SegmentTabs value={undefined} onChange={() => {}} />);
    expect(failed).not.toContain("skeleton");
    expect(failed.match(/–/g)).toHaveLength(3);
  });
  it("renders as a tab list with the URL segment selected", () => {
    const h = renderToStaticMarkup(<SegmentTabs value="convert_direct" rows={rows({ net_new: 3, convert_direct: 2 })} onChange={() => {}} />);
    expect(h).toContain('role="tablist"');
    expect(h.match(/role="tab"/g)).toHaveLength(3);
    expect(h).toMatch(/aria-selected="true"[^>]*>.*?2.*?On Nappr via aggregator/);
  });
  it("keeps multi-zone links such as Today's priority zones", () => {
    expect(parseFilters(new URLSearchParams(`segment=net_new&zone=${PRIORITY_ZONES_VALUE}`)).zone).toBe(PRIORITY_ZONES_VALUE);
    expect(parseFilters(new URLSearchParams("zone=penn,nowhere,midtown")).zone).toBe("midtown,penn");
  });
});
