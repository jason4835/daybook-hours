/**
 * Signature element 3: presence chips. One per platform in PLATFORM_ORDER.
 * Filled = listed (links to the source page). The Nappr chip always says which side of the line the hotel is on.
 */
import { CircleCheck, CircleDashed } from "lucide-react";
import { PLATFORM_ORDER, PLATFORMS } from "@shared/constants";
import type { NapprStatus, PlatformId, PlatformPresence } from "@shared/types";
import { cn, money } from "@/lib/format";
import { napprStatusText, platformLabel } from "@/lib/platform";
import { DEMO_NOT_ON_NAPPR_TITLE, useIsDemo } from "./DemoNotice";
import { Tip } from "./ui";

export function NapprStatusBadge({
  status,
  via,
  size = "md",
  href,
  className,
  tip,
}: {
  status: NapprStatus;
  via?: PlatformId;
  size?: "sm" | "md";
  href?: string;
  className?: string;
  /** An explanation for the shared hover layer (HoverTips), given demo mode. Replaces the plain title. */
  tip?: (demo: boolean) => string;
}) {
  const on = status !== "not_on_nappr";
  const demo = useIsDemo();
  const dataTip = tip?.(demo);
  // `via` arrives only when the session may see which aggregator supplies Nappr; otherwise say so generically.
  const title = dataTip
    ? undefined
    : !on && demo
      ? DEMO_NOT_ON_NAPPR_TITLE
      : status === "via_aggregator" && !via
        ? "Nappr carries this hotel through another booking site."
        : undefined;
  const text =
    status === "via_aggregator" ? (
      <>
        On Nappr <span className="font-normal">via {via ? (size === "sm" ? PLATFORMS[via]?.label : platformLabel(via)) : "an aggregator"}</span>
      </>
    ) : status === "direct" ? (
      <>
        On Nappr <span className="font-normal">direct</span>
      </>
    ) : (
      "Not on Nappr"
    );
  const cls = cn(
    "inline-flex items-center gap-1 rounded-md font-medium whitespace-nowrap",
    size === "sm" ? "h-6 px-2 text-[12px]" : "h-7 px-2 text-[13px]",
    status === "direct" && "bg-sky text-white",
    status === "via_aggregator" && "bg-sky-wash text-sky-ink shadow-[inset_0_0_0_1px_var(--color-sky-line)]",
    status === "not_on_nappr" && "bg-surface text-ink shadow-[inset_0_0_0_1px_var(--color-ink)] [background-image:none]",
    className,
  );
  const Icon = on ? CircleCheck : CircleDashed;
  const inner = (
    <>
      <Icon className={size === "sm" ? "size-3.5" : "size-4"} aria-hidden strokeWidth={2.25} />
      <span>{text}</span>
    </>
  );
  if (href && on) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={cls} title={title} data-tip={dataTip} aria-label={`${napprStatusText(status, via)} (opens Nappr listing)`}>
        {inner}
      </a>
    );
  }
  return (
    <span className={cls} aria-label={napprStatusText(status, via)} title={title} data-tip={dataTip}>
      {inner}
    </span>
  );
}

/**
 * Compact marks for list rows: short labels, no links (the row itself is the link). Each platform keeps a fixed slot
 * so the marks line up down the list; a listed one is ink with a 2 px bar in the platform's colour, an unlisted one is
 * a faint label. The caller controls display (for example `hidden sm:inline-flex`); the default is `inline-flex`. With
 * `tips` each mark carries its explanation for the shared hover layer (HoverTips) instead of a plain title.
 */
export function PresenceDots({ platforms, className, tips }: { platforms: PlatformId[]; className?: string; tips?: Partial<Record<PlatformId, string>> }) {
  const set = new Set(platforms);
  const comp = PLATFORM_ORDER.filter((p) => p !== "nappr");
  const listed = comp.filter((p) => set.has(p));
  return (
    <span className={cn(className || "inline-flex", "items-center gap-2")} aria-label={listed.length ? `Listed on ${listed.map(platformLabel).join(", ")}` : "Not listed on any competitor"}>
      {comp.map((p) => {
        const on = set.has(p);
        return (
          <span
            key={p}
            aria-hidden
            title={tips?.[p] ? undefined : `${platformLabel(p)}${on ? "" : " (not listed)"}`}
            data-tip={tips?.[p]}
            className="inline-flex w-6 shrink-0 items-center"
          >
            <span
              className={cn("inline-flex h-4 items-center px-0.5 text-[12px] leading-none", on ? "font-medium text-ink" : "text-line-strong")}
              style={on ? { boxShadow: `inset 0 -2px 0 var(--color-p-${p})` } : undefined}
            >
              {PLATFORMS[p].short}
            </span>
          </span>
        );
      })}
    </span>
  );
}

/** "BYHOURS, ResortPass or the hotel's own site": the platforms a hotel is not on, as one phrase. */
function orList(names: string[]) {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

/**
 * Lead detail: the Nappr status, then each platform the hotel sells daytime stays on (a link to the listing, with a
 * swatch in the platform's colour and the lowest price), then one quiet line naming the platforms it is not on.
 */
export function PresenceChips({
  presence,
  napprStatus,
  napprVia,
  className,
  omitNappr,
}: {
  presence: PlatformPresence[];
  napprStatus: NapprStatus;
  napprVia?: PlatformId;
  className?: string;
  /** The caller shows the Nappr status itself (the lead pane puts it beside the section title). */
  omitNappr?: boolean;
}) {
  const byPlatform = new Map(presence.map((p) => [p.platform, p]));
  const comp = PLATFORM_ORDER.filter((id) => id !== "nappr");
  const unlisted = comp.filter((id) => !byPlatform.get(id));
  const nappr = byPlatform.get("nappr");
  return (
    <div className={className}>
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-2" aria-label="Day-use platform presence">
        {omitNappr ? null : (
          <li>
            <NapprStatusBadge status={napprStatus} via={napprVia} href={nappr?.url} />
          </li>
        )}
        {comp.map((id) => {
          const p = byPlatform.get(id);
          if (!p) return null;
          const meta = PLATFORMS[id];
          const tip = (
            <div className="space-y-0.5">
              <div className="font-semibold">{platformLabel(id)}</div>
              {id === "resortpass" ? <div className="text-white/80">Day room, hours not listed</div> : null}
              {id === "direct" && p.evidence ? <div className="text-white/80">“{p.evidence}”</div> : null}
              {p.fromPrice != null ? <div className="tnum">From {money(p.fromPrice, { currency: p.currency })}</div> : null}
              {p.rating != null ? <div className="tnum">Rated {p.rating.toFixed(1)}{p.reviewCount ? ` from ${p.reviewCount.toLocaleString("en-US")}\u00A0reviews` : ""}</div> : null}
              <div className="text-white/60">Opens the listing</div>
            </div>
          );
          return (
            <li key={id}>
              <Tip content={tip}>
                <a
                  href={p.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 text-[13px] font-medium text-ink decoration-line-strong underline-offset-[3px] hover:underline hover:decoration-current"
                  aria-label={`${platformLabel(id)}: listed${p.fromPrice != null ? `, from ${money(p.fromPrice)}` : ""} (opens listing)`}
                >
                  <span aria-hidden className="size-3 shrink-0 rounded-[3px]" style={{ background: `var(--color-p-${id})` }} />
                  {meta.label}
                  {p.fromPrice != null ? <span className="font-normal text-muted tnum @[28rem]:hidden">{money(p.fromPrice, { currency: p.currency })}</span> : null}
                </a>
              </Tip>
            </li>
          );
        })}
      </ul>
      {unlisted.length ? (
        <p className="mt-2 text-[12px] text-muted">Not on {orList(unlisted.map((id) => (id === "direct" ? "the hotel’s own site" : PLATFORMS[id].label)))}</p>
      ) : null}
    </div>
  );
}
