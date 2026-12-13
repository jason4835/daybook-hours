/**
 * DEV ONLY. Hand-written day sheets for UI tests and the /kit gallery while /api/sheet and /api/d are being built.
 * Never imported by a shipped screen. Hotel and person names are invented.
 */
import type { DaySheetLink, DaySheetResponse, PublicDaySheet } from "../../shared/api";
import type { DaySheet, DaySheetReply, DaySheetRow, PlatformId, SenderProfile, TimeSlot } from "../../shared/types";
// Relative imports, like samples.ts: this file may be loaded where the path aliases are not active.
import { DAY_MASK, maskRanges, hourToHHMM, slotsMask } from "../../shared/hours";
import { PLATFORMS, PLATFORM_ORDER, ROOM_PLATFORMS } from "../../shared/constants";

const CAPTURED_AT = "2026-12-11T11:02:00.000Z";

function slot(start: string, end: string): TimeSlot {
  const [a, b] = [start, end].map((s) => Number(s.split(":")[0]) * 60 + Number(s.split(":")[1] ?? 0));
  return { start, end, durationMin: b - a };
}

function row(platform: PlatformId, slots: TimeSlot[], fromPrice?: number): DaySheetRow {
  return { platform, url: `https://example.com/${platform}/sample-hotel`, slots, fromPrice, capturedAt: CAPTURED_AT, via: "fetch" };
}

function checked(listed: PlatformId[]): DaySheet["checked"] {
  return PLATFORM_ORDER.filter((p) => p === "nappr" || (ROOM_PLATFORMS as PlatformId[]).includes(p)).map((p) => ({
    platform: p,
    label: PLATFORMS[p].label,
    listed: listed.includes(p),
  }));
}

/** Fills soldHours / unsoldHours / unsoldRanges from the rows, the way the engine does (ResortPass never counts). */
function finish(sheet: Omit<DaySheet, "soldHours" | "unsoldHours" | "unsoldRanges">): DaySheet {
  const soldHours = slotsMask(sheet.rows.filter((r) => r.platform !== "resortpass").flatMap((r) => r.slots));
  const unsoldHours = DAY_MASK & ~soldHours;
  return {
    ...sheet,
    soldHours,
    unsoldHours,
    unsoldRanges: maskRanges(unsoldHours).map((r) => ({ start: hourToHHMM(r.fromHour), end: hourToHHMM(r.toHour) })),
  };
}

export const sampleSheet: DaySheet = finish({
  hotelId: "sample-garnet-house-midtown",
  name: "Garnet House Midtown",
  address: "214 W 39th St, New York, NY 10018",
  neighborhood: "Garment District",
  zoneLabel: "Midtown West",
  stars: 4,
  capturedOn: "2026-12-11",
  rows: [
    row("dayuse", [slot("10:00", "17:00")], 95),
    row("hotelsbyday", [slot("11:00", "16:00")], 89),
    row("resortpass", []),
  ],
  neighbours: [
    {
      id: "sample-whitcomb",
      name: "The Whitcomb",
      distanceM: 300,
      stars: 4,
      rows: [{ platform: "dayuse", slots: [slot("07:00", "12:00")] }],
      extraHours: slotsMask([slot("07:00", "10:00")]),
      text: "Sells 7am to noon on Dayuse.",
    },
    {
      id: "sample-larch",
      name: "Larch Hotel Bryant Park",
      distanceM: 620,
      rows: [
        { platform: "dayuse", slots: [slot("12:00", "18:00")] },
        { platform: "byhours", slots: [slot("18:00", "22:00")] },
      ],
      extraHours: slotsMask([slot("17:00", "22:00")]),
      text: "Sells noon to 10pm on Dayuse and BYHOURS.",
    },
  ],
  facts: [
    "Your rooms are for sale by day on Dayuse and HotelsByDay, between 10am and 5pm.",
    "No site we checked sells a day room at your hotel before 10am or after 5pm.",
    "The Whitcomb, 300 m away, sells 7am to noon on Dayuse.",
  ],
  checked: checked(["dayuse", "hotelsbyday"]),
});

/** Listed, but no site shows a single window. */
export const sampleSheetNoWindows: DaySheet = finish({
  hotelId: "sample-pell-street-inn",
  name: "Pell Street Inn",
  neighborhood: "Chinatown",
  zoneLabel: "Lower Manhattan",
  capturedOn: "2026-12-11",
  rows: [row("byhours", [], 120)],
  neighbours: [],
  facts: ["BYHOURS lists a day room at your hotel from $120, with no hours shown.", "We checked Nappr, Dayuse, HotelsByDay, BYHOURS, DayBreakHotels and your own website on December 11."],
  checked: checked(["byhours"]),
});

/** Only on ResortPass: a day room with a "from" price and no listed hours. */
export const sampleSheetResortPassOnly: DaySheet = finish({
  hotelId: "sample-harbor-terrace",
  name: "Harbor Terrace Hotel",
  address: "9 Water St, Brooklyn, NY 11201",
  zoneLabel: "Brooklyn",
  capturedOn: "2026-12-11",
  rows: [row("resortpass", [], 65)],
  neighbours: [],
  facts: ["ResortPass lists a day room at your hotel from $65, with no hours shown.", "No site we checked lists the hours of a day room at your hotel."],
  checked: checked([]),
});

export const sampleSender: SenderProfile = {
  name: "Dana Sample",
  title: "Partnerships",
  company: "Nappr",
  email: "dana.sample@example.com",
};

export const sampleSenderNoEmail: SenderProfile = { name: "Dana Sample", title: "Partnerships", company: "Nappr" };

export const sampleLink: DaySheetLink = {
  token: "s4mpleT0kenAbcdefGhijklm",
  url: "https://daybook.example/d/s4mpleT0kenAbcdefGhijklm",
  createdAt: "2026-12-11T15:30:00.000Z",
};

export const sampleSheetResponse = (opts: { canShare?: boolean; share?: DaySheetLink | null; sheet?: DaySheet } = {}): DaySheetResponse => ({
  sheet: opts.sheet ?? sampleSheet,
  share: opts.share ?? null,
  canShare: opts.canShare ?? true,
});

export const samplePublicSheet: PublicDaySheet = {
  sheet: sampleSheet,
  sender: sampleSender,
  note: "This is the page I mentioned when we spoke. It only uses what the sites show publicly.",
  createdAt: sampleLink.createdAt,
};

/** Replies as GET /api/sheet returns them to a signed-in session, newest first. Names are invented. */
export const sampleReplies: DaySheetReply[] = [
  {
    id: "r4",
    hotelId: sampleSheet.hotelId,
    hotelName: sampleSheet.name,
    hours: slotsMask([slot("07:00", "10:00"), slot("18:00", "21:00")]),
    name: "Maria Lopez",
    message: "Mornings are easy for us. Evenings only on weekdays.",
    createdAt: "2026-12-12T20:40:00.000Z",
  },
  { id: "r3", hotelId: sampleSheet.hotelId, hotelName: sampleSheet.name, hours: slotsMask([slot("07:00", "10:00")]), createdAt: "2026-12-12T14:05:00.000Z" },
  { id: "r2", hotelId: sampleSheet.hotelId, hotelName: sampleSheet.name, hours: slotsMask([slot("18:00", "22:00")]), createdAt: "2026-12-11T22:15:00.000Z" },
  { id: "r1", hotelId: sampleSheet.hotelId, hotelName: sampleSheet.name, hours: slotsMask([slot("06:00", "09:00")]), createdAt: "2026-12-11T19:00:00.000Z" },
];

/** The same sheet with per-site read status: one site read on an earlier day, one not read. */
export const sampleSheetWithStatus: DaySheet = {
  ...sampleSheet,
  checked: sampleSheet.checked.map((c) =>
    c.platform === "byhours"
      ? { ...c, status: "not_read" as const }
      : c.platform === "daybreak"
        ? { ...c, status: "not_listed" as const, readOn: "2026-12-09" }
        : { ...c, status: c.listed ? ("listed" as const) : ("not_listed" as const), readOn: "2026-12-11" },
  ),
};
