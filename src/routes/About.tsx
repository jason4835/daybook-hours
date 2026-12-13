import { Link } from "react-router-dom";
import type { ReactNode } from "react";
import { CLIENT, NAPPR_PUBLIC, PLATFORM_ORDER, SIGNAL_LABEL, SIGNAL_MAX, SIGNAL_ORDER } from "@shared/constants";
import { PRIORITY_ZONES_VALUE } from "@/lib/filters";
import { DayStrip } from "@/components/DayStrip";
import { NapprStatusBadge } from "@/components/Presence";
import { SegmentBar } from "@/components/ScoreBar";
import { Block, BlockHeader, ExternalLink, PageHeader } from "@/components/ui";
import { useSession, useSummary } from "@/api/hooks";
import { platformLabel, sourceLines, sourcesIntro } from "@/lib/platform";

/**
 * What the client asked for, paraphrased (his messages were private), and the screen that answers each request.
 * Kept to screens a guest can open.
 */
export const CLIENT_REQUESTS: readonly { asked: string; where: string; to: string }[] = [
  { asked: "More direct hotel partners in New York, backed by evidence", where: "Leads, ranked on his three signals", to: "/leads" },
  { asked: "When hotels sell day rooms, next to when Nappr shows them", where: "Radar, Clock tab", to: "/radar?tab=clock" },
  { asked: "Hotels on other day-use sites but not on Nappr", where: "Leads, not on Nappr", to: "/leads?segment=net_new" },
  { asked: "His priority zones first: Midtown, Penn Station, Financial District, JFK, LaGuardia", where: "Leads in the priority zones", to: `/leads?zone=${encodeURIComponent(PRIORITY_ZONES_VALUE)}` },
  { asked: "A sourced reason for every point of a lead’s score", where: "Each lead, “Why it ranks here”", to: "/leads" },
  { asked: "A named decision-maker, with business email and profile when public", where: "Each lead, “Decision-makers”", to: "/leads" },
  { asked: "A personal first email that a person approves before it goes out", where: "Each lead, “Outreach”", to: "/leads" },
  { asked: "Prices compared with Nappr’s", where: "Radar, Prices tab (same stay length only)", to: "/radar?tab=prices" },
  { asked: "A CSV export for email and LinkedIn outreach", where: "Leads, Export CSV", to: "/leads" },
  { asked: "Daily updates and a weekly summary", where: "Today, and the weekly brief on Runs", to: "/" },
];

/** The Privacy page's one sentence on sending, from the session: true only for a signed-in member where sending is on. */
export function sendingText(emailSends: boolean): string {
  return emailSends
    ? "Approving a draft shows the exact email. Once you confirm the recipient, it sends once, and only to an address the hotel publishes or an email finder verified. Or use “Open email in” to send it yourself from Gmail or your mail app."
    : "Here Daybook sends no email. Approving a draft shows the exact email, and “Open email in” opens it in Gmail or your mail app for you to send. A deployment can turn on sending for signed-in members: each approval then sends one email, after you confirm the recipient, and only to an address the hotel publishes or an email finder verified.";
}

/** One of the three things Daybook does that other tools do not: a dark rule above, no box. */
function Feature({ title, children, to, cta }: { title: string; children: ReactNode; to: string; cta: string }) {
  return (
    <article className="border-t border-ink pt-3">
      <h2 className="font-display text-[19px] leading-tight text-ink">{title}</h2>
      <p className="mt-2 text-[14px] text-ink-2">{children}</p>
      <Link to={to} className="link mt-2 inline-block text-[13px] font-medium">
        {cta}
      </Link>
    </article>
  );
}

export default function About() {
  const { data: session } = useSession();
  const summary = useSummary();
  const reads = summary.data?.freshness.sources;
  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 md:px-8 md:py-8">
      <PageHeader
        title="About"
        sub="Daybook shows when New York hotels sell day rooms, where Nappr is missing, and gives each hotel a one-page sheet of its daytime hours."
      />
      <p className="max-w-[72ch] text-[14px] text-ink-2">
        Day-use sells hours. Other tools compare hotels or prices; Daybook compares the hours each site sells. It counts listings, not bookings, and every number shows
        which sites it came from and when.
      </p>

      <section className="mt-7 grid gap-x-8 gap-y-6 md:grid-cols-3" aria-label="What Daybook does that other tools do not">
        <Feature title="Market clock" to="/radar?tab=clock" cta="Open the market clock">
          For each zone and hour, 6am to midnight: how many hotels sell a day room, on the day-use sites or their own site, and how many of those Nappr shows. Pick a
          range of hours and the leads, map and day strips filter to it.
        </Feature>
        <Feature title="Day sheet" to="/leads" cta="Open a lead to see its sheet">
          One page for a hotel’s general manager: when each site sells their day rooms, the hours no site sells, and what nearby hotels sell then. A signed-in user
          makes the link and sends it in their own email.
        </Feature>
        <Feature
          title="Supplier trace"
          to={session?.showSuppliers ? "/radar?tab=suppliers" : "/settings#account"}
          cta={session?.showSuppliers ? "Open the supplier trace" : "Sign in under Settings to see it"}
        >
          Which site supplies each of Nappr’s New York hotels, both prices for the same stay, and where else each hotel sells. Sign-in only, since it covers Nappr’s
          partners.
        </Feature>
      </section>

      <p className="mt-7 max-w-[72ch] text-[14px] text-ink-2">
        Nappr books hotel rooms by the hour: {NAPPR_PUBLIC.hotels} hotels in {NAPPR_PUBLIC.countries} countries and territories, stays of {NAPPR_PUBLIC.stayHours}. Daybook finds New York hotels worth a direct deal, explains why, drafts the first email for a person to approve, and
        tracks what rival day-use sites sell.
      </p>

      <p className="mt-4 max-w-[72ch] text-[14px] text-ink-2">
        <Link to="/lucy" className="link">
          Lucy
        </Link>{" "}
        is an experimental assistant. Ask for something broad, like “book me meetings”: she writes a short plan, runs it with the same tools as these screens, and
        stops for your approval. She plans with Claude when hosting allows and with built-in rules otherwise; each answer says which.
      </p>

      <Block aria-labelledby="client-h" className="mt-7">
        <BlockHeader id="client-h" title={`Built for ${CLIENT.business}`} />
        <p className="max-w-[72ch] text-[14px] text-ink-2">
          Daybook was built with and for {CLIENT.person}, {CLIENT.role} of {CLIENT.business}. Here is what he asked for, in our words, and where to find it.
        </p>
        <ul className="mt-3 divide-y divide-line" aria-label={`What ${CLIENT.person} asked for`}>
          {CLIENT_REQUESTS.map((r) => (
            <li key={r.asked} className="grid gap-x-8 gap-y-0.5 py-2.5 text-[13px] md:grid-cols-3">
              <div className="text-ink md:col-span-2">{r.asked}</div>
              <div>
                <Link to={r.to} className="link">
                  {r.where}
                </Link>
              </div>
            </li>
          ))}
        </ul>
      </Block>

      <section className="mt-7" aria-labelledby="sig-h">
        <h2 id="sig-h" className="font-display text-[19px] leading-tight text-ink">
          How to read it
        </h2>
        <div className="mt-4 grid gap-x-8 gap-y-6 md:grid-cols-3">
          <article className="border-t border-ink pt-3">
            <h3 className="text-[14px] font-semibold text-ink">Day strip</h3>
            <p className="mt-1 text-[13px] text-ink-2">6am to midnight. Each bar shows the hours a site sells; Nappr is blue.</p>
            <div className="mt-4">
              <DayStrip
                showNow={false}
                labelWidth={64}
                tickHours={6}
                rows={[
                  { platform: "nappr", slots: [{ start: "09:00", end: "17:00" }] },
                  { platform: "dayuse", slots: [{ start: "07:00", end: "15:00" }] },
                ]}
              />
            </div>
            <p className="mt-2 text-[12px] text-muted">Here, Dayuse opens two hours earlier.</p>
          </article>
          <article className="border-t border-ink pt-3">
            <h3 className="text-[14px] font-semibold text-ink">Three-signal score</h3>
            <p className="mt-1 text-[13px] text-ink-2">Out of 100, in Jared’s order of priority. Each segment’s width is its maximum.</p>
            <div className="mt-4">
              <SegmentBar points={{ evidence: 35, location: 30, relationship: 17 }} height={8} />
              <ul className="mt-2 space-y-0.5 text-[12px] text-ink-2">
                {SIGNAL_ORDER.map((s) => (
                  <li key={s} className="flex justify-between">
                    <span>{SIGNAL_LABEL[s]}</span>
                    <span className="text-muted tnum">up to {SIGNAL_MAX[s]}</span>
                  </li>
                ))}
              </ul>
            </div>
          </article>
          <article className="border-t border-ink pt-3">
            <h3 className="text-[14px] font-semibold text-ink">Nappr status</h3>
            <p className="mt-1 text-[13px] text-ink-2">The one distinction that matters most, on every lead.</p>
            <div className="mt-4 flex flex-col items-start gap-2">
              <NapprStatusBadge status="via_aggregator" />
              <NapprStatusBadge status="not_on_nappr" />
            </div>
            <p className="mt-2 text-[12px] text-muted">The first is a hotel to convert to a direct deal; the second, one to sign. The chip says “on Nappr via an aggregator”; it names which one only for signed-in users of a deployment that maps Nappr’s provider codes (DAYBOOK_NAPPR_PROVIDERS).</p>
          </article>
        </div>
      </section>

      {/* The same three columns as the sections above: Privacy over the first two, the sources under the third. */}
      <div className="mt-7 grid gap-x-8 gap-y-7 md:grid-cols-3">
        <Block aria-labelledby="priv-h" className="md:col-span-2">
          <BlockHeader id="priv-h" title="Privacy" />
          <ul className="max-w-[72ch] space-y-2.5 text-[13px] text-ink-2">
            <li>
              <strong className="font-semibold text-ink">The public demo uses public data only:</strong> what each site shows any visitor. Anything synthetic is labelled
              synthetic.
            </li>
            <li>
              <strong className="font-semibold text-ink">Nothing is sent without a person’s approval.</strong> {sendingText(!!session?.emailSends)}
            </li>
            <li>
              <strong className="font-semibold text-ink">A day-sheet link is made only by a signed-in person and records nothing.</strong> The page it opens has no
              tracking, no cookies and no open counts, and the link can be revoked.
            </li>
            <li>
              <strong className="font-semibold text-ink">Nappr’s private inventory and partner details stay private.</strong> The two CSV exports and the name of the
              site that supplies each Nappr hotel appear only after sign-in, and only when the deployment configures them; neither is bundled into this page.
            </li>
            <li>
              <strong className="font-semibold text-ink">Contacts are business details from public pages,</strong> each with its source. Guessed email formats are
              labelled “unverified pattern”. Daybook never invents a person.
            </li>
            <li>
              <strong className="font-semibold text-ink">Visitors get their own workspace.</strong> Drafts and approvals made without signing in don’t touch Nappr’s.
            </li>
          </ul>
        </Block>
        <Block aria-labelledby="data-h">
          <BlockHeader id="data-h" title="Where the data comes from" meta="all web access through String" />
          {summary.data ? (
            <p className="mb-2 text-[13px] text-ink-2">
              {sourcesIntro(reads)}{" "}
              <Link to="/runs" className="link">
                Runs
              </Link>{" "}
              shows every call.
            </p>
          ) : null}
          <ul className="divide-y divide-line">
            {sourceLines(reads, summary.data?.freshness.google).map((s) => (
              <li key={s.name} className="py-2.5 text-[13px]" data-status={s.status}>
                <div className="font-semibold">{s.url ? <ExternalLink href={s.url}>{s.name}</ExternalLink> : s.name}</div>
                <div className={s.status === "missing" || s.status === "needs_key" ? "text-muted" : "text-ink-2"}>{s.how}</div>
                <div className="text-[12px] text-muted">{s.yields}</div>
              </li>
            ))}
          </ul>
        </Block>
      </div>

      <p className="mt-7 text-[12px] text-muted">
        Platforms tracked, in display order: {PLATFORM_ORDER.map((p) => platformLabel(p)).join(", ")}. ResortPass sells day rooms here but shows no hours, so it is left off the clock and price comparisons.
      </p>
    </div>
  );
}
