import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FollowUpsSummary, FollowUpView } from "@shared/api";
import { followUpLine, followUpsSummaryText, FollowUpsView } from "./FollowUps";

const NOW = new Date("2026-12-12T17:00:00Z");
const base: FollowUpView = {
  hotelId: "aliz",
  hotelName: "Aliz Hotel",
  startedAt: "2026-12-12T15:00:00Z",
  status: "active",
  demo: false,
  steps: [
    { kind: "nudge", state: "waiting", dueAt: "2026-12-15T15:00:00Z" },
    { kind: "final", state: "waiting" },
  ],
};
const drafted: FollowUpView = {
  ...base,
  steps: [{ kind: "nudge", state: "draft", dueAt: "2026-12-15T15:00:00Z", draftedAt: "2026-12-15T15:02:00Z", subject: "Following up: daytime hours at Aliz", body: "Hello,\n\nA note." }, base.steps[1]],
};
const render = (view: FollowUpView) => renderToStaticMarkup(<FollowUpsView view={view} onUpdate={() => {}} now={NOW} />);

describe("follow-ups on the day sheet card", () => {
  it("says when the reminder is written and that a reply stops it", () => {
    expect(followUpLine(base, NOW)).toBe("Next: a reminder goes into your approval queue on Dec 15, unless the hotel replies first.");
    expect(followUpLine({ ...base, demo: true }, NOW)).toBe("Next: a reminder goes into your approval queue at 10am, unless the hotel replies first.");
  });

  it("shows a written note with Approve and Skip, and says Daybook does not send it", () => {
    const html = render(drafted);
    expect(html).toContain("Following up: daytime hours at Aliz");
    expect(html).toContain("Daybook does not send it.");
    expect(html).toContain("Approve");
    expect(html).toContain("Skip, and stop follow-ups");
    expect(html).not.toContain("Mark as sent");
  });

  it("an approved note is sent by hand: Gmail, copy, mark as sent", () => {
    const html = render({ ...drafted, steps: [{ ...drafted.steps[0], state: "approved" }, base.steps[1]] });
    expect(html).toContain("Send it from your own mail, then mark it sent.");
    expect(html).toContain("mail.google.com");
    expect(html).toContain("Mark as sent");
  });

  it("says why it stopped", () => {
    expect(followUpLine({ ...base, status: "stopped", endedBy: "reply", endedAt: "2026-12-12T16:00:00Z" }, NOW)).toBe("Follow-ups stopped because the hotel replied today.");
    expect(followUpLine({ ...base, status: "stopped", endedBy: "stage", endedStage: "meeting_scheduled" }, NOW)).toBe("Follow-ups stopped because the lead moved to Meeting scheduled.");
    expect(followUpLine({ ...base, status: "stopped", endedBy: "link_withdrawn" }, NOW)).toBe("Follow-ups stopped because the link was withdrawn.");
  });

  it("labels demo timing", () => {
    expect(render({ ...base, demo: true })).toContain("demo timing: minutes instead of days");
  });

  it("sums up on Runs without middle dots", () => {
    const s: FollowUpsSummary = { active: 2, drafts: 1, stopped: 1, done: 0, next: { hotelId: "aliz", hotelName: "Aliz Hotel", kind: "nudge", at: "2026-12-15T15:00:00Z" }, timer: "x", demo: false };
    const text = followUpsSummaryText(s, NOW);
    expect(text).toBe("2 running, 1 note waiting for approval, 1 stopped by a reply or a change. Next: a reminder for Aliz Hotel on Dec 15.");
    expect(text).not.toContain("·");
  });
});
