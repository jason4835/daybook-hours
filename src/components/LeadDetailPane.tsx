import { forwardRef, useEffect } from "react";
import { ArrowLeft, Globe, MapPin, Phone, Star, TriangleAlert } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import type { LeadDetail } from "@shared/api";
import type { HotelHours, PriceComparison, PricePoint } from "@shared/types";
import { useHourBrush } from "@/lib/brush";
import { brushedHotelLine } from "./clock/sentence";
import { useSession } from "@/api/hooks";
import { APP_NAME } from "@shared/constants";
import { cn, hostOf, money, pct } from "@/lib/format";
import { platformLabel } from "@/lib/platform";
import { flagView, gapVsNappr, isLikeForLike, priceText, stayText } from "@/lib/prices";
import { Contacts } from "./Contacts";
import { DayStrip } from "./DayStrip";
import { OutreachEditor, type OutreachActions } from "./OutreachEditor";
import { Partnership } from "./Partnership";
import { NapprStatusBadge, PresenceChips } from "./Presence";
import { DaySheetCard } from "./sheet/DaySheetCard";
import { ScoreHero, TierBadge } from "./ScoreBar";
import { QualityGate, SignalLedger } from "./ScoreLedger";
import { Block, BlockHeader, ExternalLink, RatingText } from "./ui";

const LEADS_TITLE = `Leads · ${APP_NAME}`;

/**
 * "Hotel name · Leads · Daybook" while a lead is shown. AppShell titles each section in a passive effect on every path
 * change, and a parent's effects run after its children's, so the shell would overwrite this one in the same commit
 * (j/k changes the path and mounts a new pane at once). Setting it in a microtask lands after the shell's effect.
 * On cleanup it puts the section title back; if the path left Leads, the shell's own effect then names the new section.
 */
function useLeadTitle(name: string) {
  useEffect(() => {
    const title = `${name} · ${LEADS_TITLE}`;
    let live = true;
    queueMicrotask(() => {
      if (live) document.title = title;
    });
    return () => {
      live = false;
      if (document.title === title) document.title = LEADS_TITLE;
    };
  }, [name]);
}

function BrushedLine({ text }: { text: string | null }) {
  if (!text) return null;
  return <p className="mt-2 text-[13px] text-ink-2 tnum">{text}</p>;
}

export const LeadDetailPane = forwardRef<
  OutreachActions,
  {
    detail: LeadDetail;
    backTo?: string;
    /** The lead's hour masks (from its list row), for the brushed-hours line. */
    hours?: HotelHours;
  }
>(function LeadDetailPane({ detail, backTo, hours }, ref) {
  const { lead } = detail;
  const { hash } = useLocation();
  useEffect(() => {
    if (hash !== "#contacts" && hash !== "#outreach") return;
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(hash.slice(1));
      target?.scrollIntoView({ block: "start" });
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [hash, lead.id]);
  const h = lead.hotel;
  const s = lead.score;
  const brush = useHourBrush();
  useLeadTitle(h.name);
  // Until the session says otherwise, word the Nappr side as the public page (the cautious reading).
  const mode = useSession().data?.mode === "private" ? "private" : "demo";

  const stripRows = h.presence.map((p) => ({ platform: p.platform, slots: p.slots, price: p.fromPrice != null ? money(p.fromPrice, { currency: p.currency }) : undefined }));
  const brand = h.brand.kind === "independent" ? "Independent" : [h.brand.name, h.brand.parent && h.brand.parent !== h.brand.name ? h.brand.parent : null].filter(Boolean).join(", ") || "Brand unknown";

  return (
    // One document about one hotel: every section is a Block (a rule above, a heading, no box), and everything shares
    // the article's edges (px-4, md:px-6). space-y-7 puts 28 px above each rule; the Block puts 20 px under it.
    <article className="mx-auto max-w-[880px] space-y-7 px-4 py-5 md:px-6 md:py-6 [&_h2]:text-[17px]" aria-labelledby="lead-title">
      {/* Header */}
      <header>
        {backTo ? (
          <div className="mb-3 xl:hidden">
            <Link to={backTo} className="inline-flex items-center gap-1 text-[13px] text-ink-2 hover:text-ink">
              <ArrowLeft className="size-4" aria-hidden /> All leads
            </Link>
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted">
          {/* No segment label here: the Nappr status badge under "Where it sells daytime stays" says it. */}
          <span>{h.zone.label}</span>
        </div>
        <h1 id="lead-title" className="mt-1 font-display text-[30px] leading-tight text-ink">
          {h.name}
        </h1>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-2">
          <span>{brand}</span>
          <span className="inline-flex items-center gap-1">
            {h.rating != null ? <Star className="size-3 fill-current text-ink-2" aria-hidden /> : null}
            <RatingText rating={h.rating} reviews={h.reviewCount} tip={h.ratingSource ? `Rating from ${h.ratingSource === "google" ? "Google" : platformLabel(h.ratingSource)}` : undefined} />
          </span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted">
          {h.address ? (
            <span className="inline-flex items-center gap-1">
              <MapPin className="size-3.5" aria-hidden />
              {h.address}
            </span>
          ) : null}
          {h.website ? (
            <span className="inline-flex items-center gap-1">
              <Globe className="size-3.5" aria-hidden />
              <ExternalLink href={h.website}>{hostOf(h.website)}</ExternalLink>
            </span>
          ) : null}
          {h.phone ? (
            <a href={`tel:${h.phone}`} className="inline-flex items-center gap-1 hover:text-ink">
              <Phone className="size-3.5" aria-hidden />
              <span className="tnum">{h.phone}</span>
            </a>
          ) : null}
        </div>
        {s.deprioritized ? (
          <div className="mt-3 flex items-start gap-2 rounded-lg border border-[#f6d9ad] bg-warn-wash px-3 py-2 text-[13px] text-warn">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>
              <strong className="font-semibold">Below Nappr’s quality bar.</strong> {s.deprioritizedReason ?? "Score halved by the quality gate."}
            </span>
          </div>
        ) : null}
      </header>

      {/* Presence + day strip */}
      <Block aria-labelledby="presence-h">
        <BlockHeader
          id="presence-h"
          title="Where it sells daytime stays"
          actions={<NapprStatusBadge status={h.napprStatus} via={h.napprVia} href={h.presence.find((p) => p.platform === "nappr")?.url} />}
        />
        <div className="@container space-y-5">
          <PresenceChips presence={h.presence} napprStatus={h.napprStatus} napprVia={h.napprVia} omitNappr />
          <div>
            <DayStrip rows={stripRows} emptyText="No time windows found on any platform" band={brush.range} />
            {brush.range ? <BrushedLine text={brushedHotelLine(hours, h.presence, brush.range, mode)} /> : null}
          </div>
          {h.matchConfidence < 0.85 && h.presence.length > 1 ? (
            <p className="text-[12px] text-muted">
              Listings were matched across platforms with {Math.round(h.matchConfidence * 100)}% confidence. Check the links if something looks off.
            </p>
          ) : null}
        </div>
      </Block>

      {/* Score */}
      <Block aria-labelledby="score-h">
        <BlockHeader id="score-h" title="Why it ranks here" />
        <div className="space-y-5">
          <ScoreHero legend="none" total={s.total} raw={s.raw} tier={s.tier} multiplier={s.qualityMultiplier} reasons={s.reasons} points={{ evidence: s.evidence, location: s.location, relationship: s.relationship }} />
          <SignalLedger reasons={s.reasons} points={{ evidence: s.evidence, location: s.location, relationship: s.relationship }} anchors={h.zone.anchors} />
          <QualityGate reasons={s.reasons} multiplier={s.qualityMultiplier} />
        </div>
      </Block>

      {/* Comparison when Nappr has it */}
      <Comparison detail={detail} />

      <div id="contacts" tabIndex={-1} className="scroll-mt-6"><Contacts detail={detail} /></div>

      <DaySheetCard hotelId={lead.id} />

      <div id="outreach" tabIndex={-1} className="scroll-mt-6"><OutreachEditor ref={ref} detail={detail} /></div>

      {detail.pipeline ? <Partnership key={lead.id} hotelId={lead.id} pipeline={detail.pipeline} /> : null}
    </article>
  );
});

/** The lead pane's words for each flag: never "dearer", "cheaper", "less competitive" or "parity". */
export const FLAG_LABEL: Record<PriceComparison["flag"], string> = {
  nappr_higher: "Nappr higher",
  parity: "Within 5%",
  nappr_lower: "Nappr lower",
  not_comparable: "Different stay lengths",
};

/** `supplier`: the platform that supplies this hotel to Nappr. The gap is then Nappr's margin on the same room, not a rival's edge, so it is shown without the warning colour. */
function DeltaText({ p, supplier }: { p: PriceComparison; supplier?: boolean }) {
  const f = { ...flagView(p.flag), label: FLAG_LABEL[p.flag], title: p.flag === "not_comparable" ? "The two prices are for stays of different lengths, so neither is called higher or lower." : undefined };
  if (!isLikeForLike(p)) {
    return (
      <span className="text-[12px] text-muted" title={f.title}>
        {f.label}
      </span>
    );
  }
  // The competitor is the subject, and the gap is measured against Nappr's price (deltaPct is measured against theirs, so
  // "26.3% higher" for Nappr is "20.8% cheaper than Nappr" for them). Only this table says "cheaper": FLAG_LABEL and the
  // Radar keep "Nappr higher" / "Nappr lower".
  const gap = gapVsNappr(p);
  if (gap) {
    return (
      <span className={cn("font-medium tnum", supplier ? "text-ink-2" : f.deltaClass)}>
        {pct(gap.pct)} <span className="font-normal">{gap.below ? "cheaper than" : "more than"} Nappr</span>
      </span>
    );
  }
  return (
    <span className={cn("font-medium tnum", f.deltaClass)}>
      {pct(p.deltaPct, { sign: true })} <span className="font-normal">{f.label}</span>
    </span>
  );
}

/** An exact offer is just the price; a listing's lowest price says "from" so it is not read as that window's rate. */
function Comparison({ detail }: { detail: LeadDetail }) {
  const nappr = detail.prices[0]?.nappr;
  const mixedLengths = detail.prices.some((p) => !isLikeForLike(p));
  const fromPrices = detail.prices.some((p) => p.competitor.basis === "from_price" || p.nappr.basis === "from_price");
  // When Nappr lists this hotel through one of the platforms below, that platform is its supplier here, not a rival.
  const supplier = detail.lead.hotel.napprStatus === "via_aggregator" ? detail.lead.hotel.napprVia : undefined;
  const perHourTip = mixedLengths ? "Blank (—) where a listing shows a selling window rather than one stay." : undefined;
  const vsTip = mixedLengths ? "Rows marked “Different stay lengths” compare stays that are not the same length, so neither price is called higher or lower." : undefined;
  const tipped = "underline decoration-dotted decoration-line-strong underline-offset-2";
  if (!detail.prices.length) return null;
  return (
    <Block aria-labelledby="cmp-h">
      <BlockHeader id="cmp-h" title="Nappr against the competition" />
      {/* The table reaches 8 px past the column on each side, so Nappr's band can run past the text the way the ledger's
          bands do, while every cell's text stays on the column's edges. */}
      <div className="-mx-2 overflow-x-auto">
        <table className="w-full text-[13px] whitespace-nowrap">
          <caption className="sr-only">Price comparison between Nappr and each competitor for this hotel</caption>
          <thead>
            <tr className="text-left text-[12px] text-muted">
              <th scope="col" className="py-2 pr-3 pl-2 font-medium">Platform</th>
              <th scope="col" className="px-1.5 py-2 font-medium">Window</th>
              <th scope="col" className="px-1.5 py-2 text-right font-medium">Price</th>
              <th scope="col" className="px-1.5 py-2 text-right font-medium">
                <span data-tip={perHourTip} className={perHourTip ? tipped : undefined}>Per hour</span>
              </th>
              <th scope="col" className="py-2 pr-2 pl-3 text-right font-medium">
                <span data-tip={vsTip} className={vsTip ? tipped : undefined}>Price comparison</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {nappr ? (
              <tr className="bg-sky-wash text-ink">
                <th scope="row" className="rounded-l-md py-3 pr-3 pl-2 text-left font-medium">Nappr</th>
                <td className="px-1.5 py-3 tnum">{stayText(nappr)}</td>
                <td className="px-1.5 py-3 text-right font-medium tnum">{priceText(nappr)}</td>
                <td className="px-1.5 py-3 text-right tnum">{money(nappr.perHour, { cents: true })}</td>
                {/* Nothing to compare Nappr with itself; the cell keeps the band whole. */}
                <td className="rounded-r-md py-3 pr-2 pl-3" />
              </tr>
            ) : null}
            {detail.prices.map((p) => (
              <tr key={p.competitor.platform} className="border-t border-line first:border-t-0">
                <th scope="row" className="py-3 pr-3 pl-2 text-left font-medium">
                  {p.competitor.url ? <ExternalLink href={p.competitor.url}>{platformLabel(p.competitor.platform)}</ExternalLink> : platformLabel(p.competitor.platform)}
                  {p.competitor.platform === supplier ? <span className="ml-2 text-[12px] font-normal text-muted">supplier</span> : null}
                </th>
                <td className="px-1.5 py-3 tnum">{stayText(p.competitor)}</td>
                <td className="px-1.5 py-3 text-right tnum">{priceText(p.competitor)}</td>
                <td className="px-1.5 py-3 text-right tnum">{money(p.competitor.perHour, { cents: true })}</td>
                <td className="py-3 pr-2 pl-3 text-right">
                  <DeltaText p={p} supplier={p.competitor.platform === supplier} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {fromPrices ? <p className="mt-2 text-[12px] text-muted">“From” is the lowest price the listing shows, not an exact offer for that window.</p> : null}
    </Block>
  );
}

export { TierBadge };
