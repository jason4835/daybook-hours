/**
 * Standing instructions: what Lucy runs after each morning's crawl, when each last ran and what it did. Removing one
 * asks first, inline ("Remove? Yes / No"); the app has no confirm dialog to borrow.
 */
import { useState } from "react";
import { toast } from "sonner";
import type { LucyRoutine } from "@shared/lucy";
import { errorMessage, useRemoveLucyRoutine } from "@/api/hooks";
import { Block, BlockHeader, Button } from "@/components/ui";
import { count } from "@/lib/format";
import { routineLastRunText, routineText } from "./text";

export function Routines({ routines }: { routines: LucyRoutine[] }) {
  if (!routines.length) return null;
  return (
    <Block aria-labelledby="lucy-routines-h">
      <BlockHeader id="lucy-routines-h" title="Working" meta={`${count(routines.length)} ${routines.length === 1 ? "job" : "jobs"} in queue`} />
      <ul className="divide-y divide-line">
        {routines.map((r) => (
          <RoutineRow key={r.id} routine={r} />
        ))}
      </ul>
    </Block>
  );
}

export function RoutineRow({ routine, confirmingInitially = false }: { routine: LucyRoutine; confirmingInitially?: boolean }) {
  const [confirming, setConfirming] = useState(confirmingInitially);
  const remove = useRemoveLucyRoutine();
  const label = routineText(routine);
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="text-[14px] text-ink">{label}</p>
        <p className="mt-0.5 text-[12px] text-muted tnum">{routineLastRunText(routine)}</p>
      </div>
      {confirming ? (
        <div className="flex items-center gap-2" role="group" aria-label={`Remove “${label}”?`}>
          <span className="text-[13px] text-ink-2">Remove?</span>
          <Button
            size="sm"
            variant="danger"
            loading={remove.isPending}
            onClick={() =>
              remove.mutate(routine.id, {
                onSuccess: () => toast.success("Job removed", { description: label }),
                onError: (e) => {
                  setConfirming(false);
                  toast.error("It wasn’t removed", { description: errorMessage(e) });
                },
              })
            }
          >
            Yes
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={remove.isPending} autoFocus>
            No
          </Button>
        </div>
      ) : (
        <Button size="sm" variant="secondary" onClick={() => setConfirming(true)} aria-label={`Remove: ${label}`}>
          Remove
        </Button>
      )}
    </li>
  );
}
