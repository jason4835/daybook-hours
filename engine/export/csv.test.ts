import Papa from "papaparse";
import { describe, expect, it } from "vitest";
import type { Hotel, Lead, OutreachDraft } from "../../shared/types";
import { assignZone } from "../resolve";
import { buildLeads } from "../score/score";
import { csvCell, exportLeadsCsv, LEAD_CSV_COLUMNS } from "./csv";

const AT = "2026-12-11T12:00:00.000Z";

const hotel: Hotel = {
  id: "fictional-harbor-manhattan",
  name: 'Fictional "Harbor" Hotel, Midtown',
  normalizedName: "fictional harbor midtown",
  address: "1 Example St",
  city: "New York",
  state: "NY",
  zip: "10018",
  zone: assignZone({ lat: 40.7555, lng: -73.9863 }),
  stars: 4,
  rating: 4.4,
  reviewCount: 900,
  brand: { name: "Tapestry Collection", parent: "Hilton", kind: "soft_brand" },
  isMotel: false,
  presence: [
    {
      platform: "dayuse",
      url: "https://www.dayuse.com/hotels/fictional-harbor",
      fromPrice: 89,
      slots: [
        { start: "10:00", end: "15:00", durationMin: 300 },
        { start: "12:00", end: "18:00", durationMin: 360 },
      ],
      offers: [],
      capturedAt: AT,
    },
  ],
  napprStatus: "not_on_nappr",
  matchConfidence: 1,
  sources: [{ label: "Dayuse listing", url: "https://www.dayuse.com/hotels/fictional-harbor", kind: "listing" }],
};

const leads: Lead[] = buildLeads(
  [hotel, { ...hotel, id: "second-manhattan", name: "Second Fictional Hotel", presence: [], sources: [] }],
  {
    "fictional-harbor-manhattan": [
      {
        id: "c1",
        name: "Avery Placeholder",
        title: "General Manager",
        role: "gm",
        email: "=HYPERLINK(\"http://evil.test\")",
        emailStatus: "published",
        linkedinUrl: "https://www.linkedin.com/in/avery-placeholder",
        confidence: 0.9,
        sources: [{ label: "LinkedIn", url: "https://www.linkedin.com/in/avery-placeholder", kind: "linkedin" }],
        foundAt: AT,
      },
    ],
  },
);

const draft: OutreachDraft = {
  hotelId: "fictional-harbor-manhattan",
  contactId: "c1",
  subject: "Daytime rooms at Fictional Harbor",
  body: "Hi Avery,\n\nLine two, with a comma.\n\nBest,\nJared",
  linkedinNote: "-1 rooms? +more @ you",
  status: "approved",
  generatedBy: "template",
  createdAt: AT,
  approvedAt: "2026-12-12T15:00:00.000Z",
};

describe("csvCell", () => {
  it.each([
    ["plain", "plain"],
    ["a,b", '"a,b"'],
    ['say "hi"', '"say ""hi"""'],
    ["line1\nline2", '"line1\nline2"'],
    ["=1+1", "'=1+1"],
    ["+1", "'+1"],
    ["-cmd", "'-cmd"],
    ["@SUM(A1)", "'@SUM(A1)"],
    [42, "42"],
    [undefined, ""],
  ])("%j -> %j", (value, expected) => {
    expect(csvCell(value)).toBe(expected);
  });
});

describe("exportLeadsCsv", () => {
  const csv = exportLeadsCsv(leads, { "fictional-harbor-manhattan": draft });

  it("starts with a BOM, uses CRLF and the exact column order", () => {
    expect(csv.startsWith("﻿")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    expect(csv.slice(1).split("\r\n")[0]).toBe(LEAD_CSV_COLUMNS.join(","));
    expect(LEAD_CSV_COLUMNS).toHaveLength(33);
  });

  it("round-trips through a CSV parser with one row per lead", () => {
    const parsed = Papa.parse<Record<string, string>>(csv.slice(1), { header: true, skipEmptyLines: true, newline: "\r\n" });
    expect(parsed.errors).toEqual([]);
    expect(parsed.data).toHaveLength(2);
    const first = parsed.data[0];
    expect(first).toMatchObject({
      hotel_name: 'Fictional "Harbor" Hotel, Midtown',
      zone: "Midtown",
      brand: "Tapestry Collection",
      chain_group: "Hilton",
      independent: "no",
      nappr_status: "Not on Nappr",
      platforms: "Dayuse",
      dayuse_from_price: "89",
      dayuse_slots: "10:00-15:00; 12:00-18:00",
      sells_direct: "no",
      segment: "Not on Nappr",
      contact_name: "Avery Placeholder",
      contact_email: "'=HYPERLINK(\"http://evil.test\")",
      email_status: "published",
      email_body: "Hi Avery,\n\nLine two, with a comma.\n\nBest,\nJared",
      linkedin_note: "'-1 rooms? +more @ you",
      outreach_status: "approved",
      approved_at: "2026-12-12T15:00:00.000Z",
      source_links: "https://www.dayuse.com/hotels/fictional-harbor https://www.linkedin.com/in/avery-placeholder",
    });
    expect(Number(first.lead_score)).toBe(leads[0].score.total);
    expect(parsed.data[1]).toMatchObject({ hotel_name: "Second Fictional Hotel", contact_name: "", outreach_status: "not drafted" });
  });

  it("filters by outreach status", () => {
    const approved = exportLeadsCsv(leads, { "fictional-harbor-manhattan": draft }, { statuses: ["approved"] });
    const rows = Papa.parse<Record<string, string>>(approved.slice(1), { header: true, skipEmptyLines: true }).data;
    expect(rows.map((r) => r.hotel_name)).toEqual(['Fictional "Harbor" Hotel, Midtown']);
    const none = exportLeadsCsv(leads, {}, { statuses: ["approved"] });
    expect(none).toBe(`﻿${LEAD_CSV_COLUMNS.join(",")}\r\n`);
  });
});
