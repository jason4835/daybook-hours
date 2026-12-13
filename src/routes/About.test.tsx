import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as RTooltip from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { SessionInfo } from "@shared/api";
import { CLIENT } from "@shared/constants";
import { keys } from "@/api/hooks";
import About, { CLIENT_REQUESTS, sendingText } from "./About";

const guest: SessionInfo = { workspace: "v-123", signedIn: false, mode: "demo", privateAvailable: true, loginRequired: false, stringKey: false, llm: false, emailSends: false };

function render(session: SessionInfo = guest) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  qc.setQueryData(keys.session, session);
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <RTooltip.Provider>
        <MemoryRouter initialEntries={["/about"]}>
          <About />
        </MemoryRouter>
      </RTooltip.Provider>
    </QueryClientProvider>,
  );
}

const text = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"');

describe("About: who it was built for", () => {
  it("names the person, his role and the business in a sentence-case section", () => {
    const h = render();
    expect(h).toMatch(/<h2 id="client-h"[^>]*>Built for Nappr<\/h2>/);
    expect(text(h)).toContain(`${CLIENT.person}, ${CLIENT.role} of ${CLIENT.business}`);
  });

  it("lists each request with a link to the screen that answers it", () => {
    const h = render();
    const list = /<ul[^>]*aria-label="What [^"]*asked for"[^>]*>([\s\S]*?)<\/ul>/.exec(h)?.[1] ?? "";
    const items = list.match(/<li/g) ?? [];
    expect(items).toHaveLength(CLIENT_REQUESTS.length);
    for (const r of CLIENT_REQUESTS) {
      expect(text(list)).toContain(r.asked);
      expect(list).toContain(`href="${r.to.replace(/&/g, "&amp;")}"`);
    }
  });

  it("paraphrases him: his private messages are never quoted on the page", () => {
    // The verbatim quotation is not in the public repository at all; the page has no quotation block either.
    expect(render()).not.toMatch(/<blockquote|<q[\s>]/);
    expect(CLIENT).not.toHaveProperty("quote");
  });

  it("links only to screens a guest can open", () => {
    for (const r of CLIENT_REQUESTS) expect(r.to).not.toMatch(/suppliers|settings|login/);
  });
});

describe("About: what Daybook sends", () => {
  const member: SessionInfo = { ...guest, workspace: "nappr", signedIn: true, mode: "private", emailSends: true };

  it("says one thing about sending: where sending is off, it sends nothing and says how it can be switched on", () => {
    const t = text(render());
    expect(t).toContain(sendingText(false));
    expect(t).toContain("Here Daybook sends no email");
    expect(t).not.toContain("Daybook sends nothing");
    expect(t).not.toContain(sendingText(true));
  });

  it("says approval sends the email once only where the session can send", () => {
    const t = text(render(member));
    expect(t).toContain(sendingText(true));
    expect(t).not.toContain("Here Daybook sends no email");
  });

  it("hard-codes nothing about Google Hotels: that row comes from the sources table", () => {
    const src = readFileSync(join(__dirname, "About.tsx"), "utf8");
    expect(src).not.toMatch(/Google/);
  });
});
