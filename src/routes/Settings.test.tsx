import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as RTooltip from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { InventoryStatus, SessionInfo, Settings as SettingsData } from "@shared/api";
import { DEFAULT_SENDER } from "@shared/constants";
import { keys } from "@/api/hooks";
import { zoneChoices } from "@/lib/filters";
import { dataRedirectTarget, NAV } from "@/lib/nav";
import Settings, { AccountSection, connectionLines, DataSection, LucySection, lucyIntroText, PreferencesSection, SenderSection } from "./Settings";

const guest: SessionInfo = { workspace: "v-123", signedIn: false, mode: "demo", privateAvailable: true, loginRequired: false, stringKey: false, llm: false, emailSends: false };
const member: SessionInfo = { ...guest, workspace: "nappr", signedIn: true, mode: "private" };

const inventory: InventoryStatus = { mode: "demo", hotels: 74, offers: 0, sourceLabel: "Nappr public listing" };

function wrap(node: React.ReactNode, session: SessionInfo | undefined = guest, extra: (qc: QueryClient) => void = () => {}) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (session) qc.setQueryData(keys.session, session);
  qc.setQueryData<SettingsData>(keys.settings, { sender: { ...DEFAULT_SENDER } });
  qc.setQueryData(keys.inventory, inventory);
  extra(qc);
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <RTooltip.Provider>
        <MemoryRouter initialEntries={["/settings"]}>{node}</MemoryRouter>
      </RTooltip.Provider>
    </QueryClientProvider>,
  );
}

const text = (html: string) => html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");

describe("Settings", () => {
  it("is one page: an h1, then six h2 sections in order, each with an id to link to", () => {
    const h = wrap(<Settings />);
    expect(h.match(/<h1[^>]*>([^<]+)</)?.[1]).toBe("Settings");
    expect([...h.matchAll(/<h2[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(["Account", "Sender profile", "Preferences", "Lucy", "Connections", "Data"]);
    for (const id of ["account", "sender", "preferences", "lucy", "connections", "data"]) expect(h).toContain(`id="${id}"`);
  });

  it("replaces Data in the navigation, with the gear and the old g d chord", () => {
    const item = NAV.find((n) => n.to === "/settings");
    expect(item).toMatchObject({ label: "Settings", key: "d", group: "secondary" });
    expect(NAV.some((n) => n.to === "/data")).toBe(false);
  });

  it("sends old /data addresses to its Data section, query string kept", () => {
    expect(dataRedirectTarget("http://localhost:5173/data")).toBe("/settings#data");
    expect(dataRedirectTarget("http://localhost:5173/data?x=1&y=2")).toBe("/settings?x=1&y=2#data");
  });
});

describe("Account", () => {
  it("offers a labelled passcode field and says what signing in unlocks", () => {
    const h = wrap(<AccountSection />);
    const id = /<input id="([^"]+)" type="password"/.exec(h)?.[1];
    expect(id).toBeTruthy();
    expect(h).toContain(`for="${id}"`);
    expect(text(h)).toContain("Signing in with email and password unlocks Nappr’s private inventory");
    expect(text(h)).toContain("Lucy’s standing instructions");
    expect(text(h)).toContain("|Sign in|");
    expect(text(h)).toContain("|Guest|");
  });

  it("says plainly when the deployment has no passcode, with no field", () => {
    const h = wrap(<AccountSection />, { ...guest, privateAvailable: false });
    expect(text(h)).toContain("Sign-in is not configured");
    expect(h).not.toContain('type="password"');
  });

  it("offers sign-out when signed in", () => {
    const h = wrap(<AccountSection />, member);
    expect(text(h)).toContain("|Sign out|");
    expect(text(h)).toContain("|Signed in|");
    expect(h).not.toContain('type="password"');
  });
});

describe("Sender profile", () => {
  it("is read-only for guests, with the reason and a way to sign in", () => {
    const h = wrap(<SenderSection signedIn={false} />);
    expect(h).toMatch(/<fieldset disabled=""/);
    expect(h).toContain('href="/settings#account"');
    expect(text(h)).toContain("to change who drafts are signed by.");
    expect(text(h)).not.toContain("Save profile");
  });

  it("can be saved when signed in", () => {
    const h = wrap(<SenderSection signedIn />, member);
    expect(h).not.toMatch(/<fieldset disabled/);
    expect(text(h)).toContain("Save profile");
  });
});

describe("Preferences", () => {
  it("has three labelled controls, hover explanations off and the rest on by default, and the Leads zone choices", () => {
    const h = wrap(<PreferencesSection />);
    expect(text(h)).toContain("saved in this browser only");
    const boxes = [...h.matchAll(/<input id="([^"]+)" type="checkbox"([^>]*)>/g)];
    expect(boxes).toHaveLength(2);
    for (const [, id, rest] of boxes) {
      expect(h).toContain(`for="${id}"`);
      // Shortcuts are on; hover explanations are off until someone asks for them.
      expect(rest.includes('checked=""')).toBe(!id.endsWith("-tips"));
      expect(rest).toContain(`aria-describedby="${id}-d"`);
    }
    const select = /<select id="([^"]+)"/.exec(h)?.[1];
    expect(h).toContain(`for="${select}"`);
    const options = [...h.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]);
    expect(options).toEqual(["", ...zoneChoices().map((c) => c.value)]);
    expect(text(h)).toContain("|All zones|");
  });
});

describe("Lucy", () => {
  it("tells guests that standing instructions need sign-in, and links to Lucy", () => {
    const h = wrap(<LucySection signedIn={false} />);
    expect(text(h)).toContain("Standing instructions need sign-in.");
    expect(h).toContain('href="/lucy"');
  });

  it("lists the workspace's standing instructions with Remove when signed in", () => {
    const h = wrap(<LucySection signedIn />, member, (qc) =>
      qc.setQueryData(keys.lucy, {
        conversation: null,
        suggestions: [],
        markets: [],
        capabilities: { claude: false, canSchedule: true, stringBrowser: false },
        routines: [{ id: "r1", action: "prepare_drafts", count: 25, request: "prepare 25 outreach emails every morning", createdAt: "2026-12-11T12:00:00Z" }],
      }),
    );
    expect(text(h)).toContain("1 standing instruction");
    expect(text(h)).toContain("|Remove|");
  });
});

describe("Connections", () => {
  const fresh = { snapshotDate: "2026-12-11", capturedAt: "2026-12-11T11:00:00Z", source: "seed" as const };

  it("says what each connection means without claiming more than the session says", () => {
    const lines = connectionLines(guest, fresh);
    expect(lines.map((l) => [l.label, l.status])).toEqual([
      ["Claude", "Not set"],
      ["String", "Not set"],
      ["Email sending", "Preview"],
      ["Data last read", "Bundled"],
    ]);
    expect(lines[3].meaning).toBe("Data last pulled Dec 11, from the dataset bundled with this deployment.");
    const on = connectionLines({ ...member, llm: true, stringKey: true, emailSends: true }, { ...fresh, source: "live" });
    expect(on.map((l) => l.status)).toEqual(["Connected", "Connected", "Live", "Own crawl"]);
  });

  it("adds a daily crawl line only while it is paused, naming the bundled reading and the paused standing instructions", () => {
    expect(connectionLines(guest, fresh, false).map((l) => l.label)).not.toContain("Daily crawl");
    const paused = connectionLines(guest, fresh, true).find((l) => l.label === "Daily crawl");
    expect(paused).toMatchObject({ status: "Paused", tone: "neutral" });
    expect(paused!.meaning).toBe(
      "No crawl runs on a schedule, so the data is the bundled reading of Dec 11. Standing instructions are paused while the daily crawl is paused, because they run after each morning’s crawl.",
    );
  });

  it("says Lucy’s standing instructions are paused while the daily crawl is, and not otherwise", () => {
    expect(lucyIntroText(false)).not.toMatch(/paused/);
    expect(lucyIntroText(true)).toMatch(/Standing instructions are paused while the daily crawl is paused/);
  });

  it("never shows the workspace id, a key or an environment variable", () => {
    for (const l of connectionLines(member, undefined)) {
      expect(`${l.status} ${l.meaning}`).not.toMatch(/nappr\b|_KEY|DAYBOOK_|sk-|@/);
    }
  });
});

describe("Data", () => {
  it("keeps uploads behind sign-in", () => {
    const g = wrap(<DataSection signedIn={false} />);
    expect(g).not.toContain('type="file"');
    expect(text(g)).toContain("Sign in above");
    const m = wrap(<DataSection signedIn />, member);
    expect(m.match(/type="file"/g)).toHaveLength(2);
    expect(text(m)).toContain("Upload and preview");
  });

  it("says when private inventory is switched off on the deployment", () => {
    const h = wrap(<DataSection signedIn={false} />, { ...guest, privateAvailable: false });
    expect(text(h)).toContain("Private inventory is switched off on this deployment");
    expect(h).not.toContain('href="/settings#account"');
  });
});
