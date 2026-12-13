/**
 * The lead's partnership stage and its log, for signed-in members (the server sends `pipeline` only to them, so this
 * block is never shown to a guest). Stages past "contacted" are commercial claims and are confirmed first. The log is the
 * stage history only: the server's optional delivery state for each event is not shown.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { PipelineEvent, PipelineStage, PipelineView } from "@shared/api";
import { PIPELINE_STAGE_LABEL, PIPELINE_STAGES } from "@shared/constants";
import { ApiError } from "@/api/client";
import { errorMessage, keys, useSetStage } from "@/api/hooks";
import { formatWhenNY } from "@/lib/time";
import { Block, BlockHeader, Button, Tip } from "./ui";

const FUNNEL = PIPELINE_STAGES.filter((s) => s !== "closed_lost");

/** Mirrors the server (netlify/functions/lib/pipeline.ts); the server still asks (422) if the two ever disagree. */
export const needsConfirmation = (s: PipelineStage) => FUNNEL.indexOf(s as (typeof FUNNEL)[number]) > FUNNEL.indexOf("contacted");

const BY_TEXT: Record<PipelineEvent["by"], string> = {
  member: "Changed by a member",
  email_sent: "Set when the approved email was sent",
};

export function eventText(e: PipelineEvent): string {
  const to = PIPELINE_STAGE_LABEL[e.to];
  return e.from ? `${PIPELINE_STAGE_LABEL[e.from]} → ${to}` : `Entered the pipeline as ${to}`;
}

/** The second line of an event: who or what changed it, and when. */
export function eventNote(e: PipelineEvent, now?: Date): string {
  return `${BY_TEXT[e.by]} ${formatWhenNY(e.at, now)}.`;
}

/**
 * What a refused stage change means for the screen. The server asks for confirmation (422) when the client did not;
 * a 409 means the stage on screen is out of date (someone else moved it, or an approved email set it to contacted),
 * so the lead is fetched again and the person chooses with the real stage in view.
 */
export function stageErrorAction(e: unknown): { kind: "confirm" } | { kind: "refetch" | "error"; message: string } {
  if (e instanceof ApiError && e.code === "confirmation_required") return { kind: "confirm" };
  if (e instanceof ApiError && e.status === 409) {
    if (e.code === "no_change") return { kind: "refetch", message: "The lead is already at that stage." };
    if (e.code === "busy") return { kind: "refetch", message: "Someone else was changing this stage. The current stage is shown now; try again." };
    return { kind: "refetch", message: "The stage changed since you opened this lead. The current stage is shown now; choose again." };
  }
  return { kind: "error", message: errorMessage(e) };
}

export function Partnership({ hotelId, pipeline }: { hotelId: string; pipeline: PipelineView }) {
  const qc = useQueryClient();
  const setStage = useSetStage(hotelId);
  const [confirming, setConfirming] = useState<PipelineStage | null>(null);
  const current = pipeline.stage;

  const submit = (stage: PipelineStage, confirmed?: boolean) =>
    setStage.mutate(
      { stage, expectedStage: current, ...(confirmed ? { confirmed } : {}) },
      {
        onSuccess: () => setConfirming(null),
        onError: (e) => {
          const action = stageErrorAction(e);
          if (action.kind === "confirm") {
            setConfirming(stage);
            return;
          }
          setConfirming(null);
          toast.error("The stage wasn’t changed", { description: action.message });
          if (action.kind === "refetch") void qc.invalidateQueries({ queryKey: keys.lead(hotelId) });
        },
      },
    );
  const choose = (value: string) => {
    const stage = value as PipelineStage;
    if (stage === current) return setConfirming(null);
    if (needsConfirmation(stage)) setConfirming(stage);
    else submit(stage);
  };

  return (
    <Block aria-labelledby="partnership-h">
      <BlockHeader id="partnership-h" title="Partnership" meta={current ? PIPELINE_STAGE_LABEL[current] : "Not in the pipeline"} />
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <label htmlFor="stage-select" className="text-muted">
            Stage
          </label>
          <select
            id="stage-select"
            value={confirming ?? current ?? ""}
            disabled={setStage.isPending}
            onChange={(e) => choose(e.target.value)}
            className="h-8 rounded-md border border-field bg-surface px-2 text-[13px]"
          >
            {current === null ? <option value="">Not in the pipeline</option> : null}
            {PIPELINE_STAGES.map((s) => (
              <option key={s} value={s}>
                {PIPELINE_STAGE_LABEL[s]}
              </option>
            ))}
          </select>
        </div>

        {confirming ? (
          <div role="group" aria-label="Confirm stage change" className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="text-ink-2">
              Mark as <strong className="font-semibold">{PIPELINE_STAGE_LABEL[confirming]}</strong>? This records a claim about the partnership.
            </span>
            <Tip content={`Record “${PIPELINE_STAGE_LABEL[confirming]}” for this hotel`}>
              <Button size="sm" variant="primary" loading={setStage.isPending} onClick={() => submit(confirming, true)}>
                Confirm
              </Button>
            </Tip>
            <Tip content="Keep the current stage">
              <Button size="sm" variant="ghost" disabled={setStage.isPending} onClick={() => setConfirming(null)}>
                Cancel
              </Button>
            </Tip>
          </div>
        ) : null}

        <section aria-labelledby="partnership-activity-h">
          <h3 id="partnership-activity-h" className="text-[12px] font-semibold text-muted">
            Partnership activity
          </h3>
          {pipeline.events.length ? (
            <ul className="mt-1.5 space-y-1.5">
              {pipeline.events.map((e) => (
                <li key={e.id} className="text-[13px]">
                  <span className="text-ink">{eventText(e)}</span>
                  <span className="block text-[12px] text-muted">{eventNote(e)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-[13px] text-muted">No changes yet.</p>
          )}
        </section>
      </div>
    </Block>
  );
}
