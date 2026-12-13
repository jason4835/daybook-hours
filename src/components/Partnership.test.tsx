import { renderToStaticMarkup } from "react-dom/server";
import * as RTooltip from "@radix-ui/react-tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { PipelineEvent, PipelineView } from "@shared/api";
import { ApiError } from "@/api/client";
import { keys } from "@/api/hooks";
import { sampleSession } from "@/dev/samples";
import { eventNote, eventText, needsConfirmation, Partnership, stageErrorAction } from "./Partnership";

function render(pipeline: PipelineView, whop?: boolean) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (whop !== undefined) qc.setQueryData(keys.session, { ...sampleSession, signedIn: true, whop });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <RTooltip.Provider>
        <Partnership hotelId="aliz" pipeline={pipeline} />
      </RTooltip.Provider>
    </QueryClientProvider>,
  );
}

const at = "2026-12-11T15:00:00.000Z";
const now = new Date("2026-12-11T18:00:00.000Z");

describe("Partnership block", () => {
  it("gives a member a labelled stage control and lists the log newest first", () => {
    const html = render(
      {
        stage: "responded",
        events: [
          { id: "2", from: "contacted", to: "responded", at, by: "member", whop: "queued" },
          { id: "1", from: null, to: "contacted", at, by: "email_sent" },
        ],
      },
      true,
    );
    expect(html).toContain('<label for="stage-select"');
    expect(html).toContain('id="stage-select"');
    expect(html).toContain("Partnership activity");
    expect(html.indexOf("Contacted → Responded")).toBeLessThan(html.indexOf("Entered the pipeline as Contacted"));
    expect(html).toContain("Set when the approved email was sent");
    expect(html).not.toContain(" · ");
  });

  it("offers 'Not in the pipeline' for a lead with no stage", () => {
    const html = render({ stage: null, events: [] }, false);
    expect(html).toContain('<option value="" selected="">Not in the pipeline</option>');
    expect(html).toContain("No changes yet.");
  });

  it("shows stage history only: no Whop wording whether or not Whop is configured", () => {
    const events: PipelineEvent[] = [{ id: "1", from: "qualified", to: "responded", at, by: "member", whop: "delivered" }];
    for (const whop of [true, false, undefined]) expect(render({ stage: "responded", events }, whop)).not.toMatch(/whop/i);
  });
});

describe("Partnership helpers", () => {
  it("asks for confirmation only past contacted, as the server does", () => {
    expect(needsConfirmation("qualified")).toBe(false);
    expect(needsConfirmation("contacted")).toBe(false);
    expect(needsConfirmation("closed_lost")).toBe(false);
    expect(needsConfirmation("responded")).toBe(true);
    expect(needsConfirmation("meeting_scheduled")).toBe(true);
    expect(needsConfirmation("partnership_secured")).toBe(true);
  });

  it("describes each event's origin and time, ignoring the delivery state", () => {
    const e: PipelineEvent = { id: "1", from: "qualified", to: "contacted", at, by: "member" };
    expect(eventText(e)).toBe("Qualified → Contacted");
    expect(eventNote(e, now)).toBe("Changed by a member today 10am.");
    expect(eventNote({ ...e, whop: "failed" }, now)).toBe("Changed by a member today 10am.");
    expect(eventNote({ ...e, by: "email_sent" }, now)).toContain("Set when the approved email was sent");
  });

  it("turns the server's refusals into the right next step", () => {
    expect(stageErrorAction(new ApiError(422, "confirmation_required", "Confirm"))).toEqual({ kind: "confirm" });
    const stale = stageErrorAction(new ApiError(409, "stale_stage", "The stage changed since you looked."));
    expect(stale.kind).toBe("refetch");
    expect(stale.kind !== "confirm" && stale.message).toMatch(/changed since you opened this lead/);
    expect(stageErrorAction(new ApiError(409, "no_change", "")).kind).toBe("refetch");
    expect(stageErrorAction(new ApiError(409, "busy", "")).kind).toBe("refetch");
    expect(stageErrorAction(new ApiError(503, "pipeline_unavailable", "Nothing changed; try again."))).toEqual({
      kind: "error",
      message: "Nothing changed; try again.",
    });
  });
});
