import { Link } from "react-router-dom";
import type { RadarResponse } from "@shared/api";
import type { SlotFlag } from "@shared/types";
import { ZONES } from "@shared/constants";
import { DayStrip } from "@/components/DayStrip";
import { Block, BlockHeader, EmptyState } from "@/components/ui";
import { count } from "@/lib/format";
import { useHourBrush } from "@/lib/brush";

const FLAGS: SlotFlag[] = ["competitor_earlier", "competitor_later", "competitor_longer"];

const FLAG_PHRASE: Record<SlotFlag, string> = {
  competitor_earlier: "opens earlier",
  competitor_later: "closes later",
  competitor_longer: "sells longer stays",
};

/** One sentence from a hotel's flags: "A competitor opens earlier, closes later and sells longer stays". */
export function slotFlagSentence(flags: readonly SlotFlag[]): string {
  const parts = FLAGS.filter((f) => flags.includes(f)).map((f) => FLAG_PHRASE[f]);
  if (!parts.length) return "";
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `A competitor ${list}`;
}

/** Only hotels where a competitor sells better hours, each with a sentence saying how. */
export function SlotsTab({ data }: { data: RadarResponse }) {
  const brush = useHourBrush();
  const all = data.radar.slots;
  const flagged = all.filter((s) => s.flags.length > 0);
  const rows = flagged.slice().sort((a, b) => b.flags.length - a.flags.length || a.name.localeCompare(b.name));

  if (all.length === 0) {
    return (
      <Block rule={false}>
        <EmptyState title="No shared hotels to compare hours for yet">
          Hours are compared for hotels on Nappr and on at least one competitor. They appear after a crawl reads both sides.
        </EmptyState>
      </Block>
    );
  }

  return (
    <Block aria-labelledby="slots-h" rule={false}>
      <BlockHeader
        id="slots-h"
        title="Who sells which hours"
        meta={`${count(flagged.length)} of ${count(all.length)} hotels have a competitor with better hours`}
      />
      {rows.length === 0 ? (
        <EmptyState compact title="No competitor sells better hours">
          Nappr’s hours are as good as every competitor’s.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {rows.map((s) => (
            <li key={s.hotelId} className="py-4">
              <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <Link to={`/leads/${s.hotelId}`} className="text-[14px] font-semibold text-ink hover:underline">
                  {s.name}
                </Link>
                <span className="text-[12px] text-muted">{ZONES[s.zone]?.label}</span>
                <span className="text-[13px] text-ink-2">{slotFlagSentence(s.flags)}</span>
              </div>
              <DayStrip rows={[{ platform: "nappr", slots: s.nappr }, ...s.competitors]} showNow={false} labelWidth={104} band={brush.range} />
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}
