import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import * as RTooltip from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { LeadDetail } from "@shared/api";
import type { EmailDelivery, OutreachDraft } from "@shared/types";
import { keys } from "@/api/hooks";
import { sampleDetail, sampleLeads, sampleOutreach, sampleSession } from "@/dev/samples";
import { blurOnEscape, OutreachEditor } from "./OutreachEditor";

/** A sample lead whose outreach is still a draft. */
function draftDetail(): LeadDetail {
  const lead = sampleLeads.find((l) => sampleOutreach(l)?.status === "draft") ?? sampleLeads[0];
  const detail = sampleDetail(lead.id)!;
  const outreach = detail.outreach ?? sampleOutreach(lead);
  return { ...detail, outreach: outreach ? { ...outreach, status: "draft" } : outreach };
}

function render(emailSends: boolean, detail: LeadDetail = draftDetail(), signedIn = emailSends): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(keys.session, { ...sampleSession, signedIn, emailSends });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <RTooltip.Provider>
        <MemoryRouter>
          <OutreachEditor detail={detail} />
        </MemoryRouter>
      </RTooltip.Provider>
    </QueryClientProvider>,
  );
}

/** The draft lead with its outreach changed. */
function withOutreach(patch: Partial<OutreachDraft>): LeadDetail {
  const detail = draftDetail();
  return { ...detail, outreach: { ...detail.outreach!, ...patch } };
}

const delivery = (status: EmailDelivery["status"]): EmailDelivery => ({
  mode: "live",
  status,
  at: "2026-12-11T15:00:00.000Z",
  to: "gm@hotel.example",
  subject: "s",
  body: "b",
  ...(status === "unknown" ? { reason: "The email service did not confirm this email, so it may have been sent." } : {}),
});

describe("OutreachEditor: after a real send", () => {
  it("offers no undo and no Edit draft for an email Daybook sent", () => {
    const html = render(true, withOutreach({ status: "sent", sentAt: "2026-12-11T15:00:00.000Z", delivery: delivery("sent") }));
    expect(html).toContain("Sent by Daybook");
    expect(html).not.toContain("Mark as not sent");
    expect(html).not.toContain("Edit draft");
    expect(html).toContain("cannot be unsent");
  });

  it("still offers both after a person marked it sent", () => {
    const html = render(false, withOutreach({ status: "sent", sentAt: "2026-12-11T15:00:00.000Z" }));
    expect(html).toContain("Mark as not sent");
    expect(html).toContain("Edit draft");
  });

  it("after an unconfirmed send, asks a signed-in person what Resend shows instead of offering Mark as sent", () => {
    const html = render(true, withOutreach({ status: "approved", delivery: delivery("unknown") }));
    expect(html).toContain("Not confirmed: check before sending again");
    expect(html).toContain("It may have been sent to gm@hotel.example");
    expect(html).toContain("It was sent");
    expect(html).toContain("It was not sent");
    expect(html).not.toContain("Mark as sent");
  });
});

describe("OutreachEditor: the greeting and the To line", () => {
  it("warns when the greeting names someone other than the recipient", () => {
    const detail = draftDetail();
    const to = detail.lead.contacts.find((c) => c.id === (detail.outreach?.contactId ?? detail.lead.primaryContactId)) ?? detail.lead.contacts[0];
    expect(to).toBeDefined();
    const html = render(false, withOutreach({ body: `Hi Zebulon,\n\n${detail.outreach!.body}` }));
    expect(html).toContain(`The greeting is to Zebulon, but this email goes to ${to.name}.`);
    expect(render(false, withOutreach({ body: `Hi ${to.name.split(" ")[0]},\n\nText.` }))).not.toContain("The greeting is to");
  });
});

describe("OutreachEditor: approving where it can send a real email", () => {
  it("is a plain Approve while approving only previews", () => {
    const html = render(false);
    expect(draftDetail().outreach?.status).toBe("draft");
    expect(html).toContain("Approve");
    expect(html).not.toContain("Approve and send email");
    expect(html).not.toContain("Live sending is on");
  });

  it("says on the button and beside it that a real email goes out, and that it will ask first", () => {
    const html = render(true);
    expect(html).toContain("Approve and send email…");
    expect(html).toContain("Live sending is on. Approving sends a real email from Daybook to the hotel");
    expect(html).toContain("You will be asked to confirm first.");
  });
});

describe("OutreachEditor: a recipient with no email address", () => {
  const NO_ADDRESS = "No email address is known for this contact. Approving records the draft; it cannot be emailed.";
  /** The draft lead with every contact's address removed, as a guest or a lookup with no address would leave it. */
  function withoutEmails(): LeadDetail {
    const detail = draftDetail();
    return { ...detail, lead: { ...detail.lead, contacts: detail.lead.contacts.map((c) => ({ ...c, email: undefined, emailStatus: "none" as const })) } };
  }

  it("says so beside Approve for a signed-in person, and keeps Approve", () => {
    expect(draftDetail().lead.contacts.length).toBeGreaterThan(0);
    const html = render(false, withoutEmails(), true);
    expect(html).toContain(NO_ADDRESS);
    expect(html).toContain("Approve");
  });

  it("says nothing when the recipient has an address", () => {
    expect(draftDetail().lead.contacts.every((c) => c.email)).toBe(true);
    expect(render(false, draftDetail(), true)).not.toContain(NO_ADDRESS);
  });

  it("says nothing to a guest, who is never shown addresses", () => {
    expect(render(false, withoutEmails(), false)).not.toContain(NO_ADDRESS);
  });
});

describe("OutreachEditor: keys", () => {
  it("leaves a field on Esc and only on Esc, for the subject, body and LinkedIn note alike", () => {
    let blurred = 0;
    const currentTarget = { blur: () => void blurred++ } as unknown as HTMLElement;
    blurOnEscape({ key: "a", currentTarget });
    expect(blurred).toBe(0);
    blurOnEscape({ key: "Escape", currentTarget });
    expect(blurred).toBe(1);
  });

  it("says who wrote the draft in words, with no sparkle", () => {
    const html = render(false);
    expect(html).not.toContain("lucide-sparkles");
  });
});
