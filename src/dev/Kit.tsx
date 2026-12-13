/**
 * DEV ONLY component gallery at /kit (not linked, not in production builds).
 * Renders the signature elements in every state from typed samples.
 */
import { DayStrip, DayStripMini } from "@/components/DayStrip";
import { LeadRowItem, OutreachStatusBadge, rowStripRows } from "@/components/LeadRowItem";
import { NapprStatusBadge, PresenceChips, PresenceDots } from "@/components/Presence";
import { ScoreCompact, ScoreHero, SegmentBar, TierBadge } from "@/components/ScoreBar";
import { RunStatusBadge, StepIcon, SurfaceBadge } from "@/components/RunBits";
import { Badge, Button, EmptyState, ErrorState, Panel, PanelHeader, SkeletonRows } from "@/components/ui";
import { ApiError } from "@/api/client";
import { sampleLeads, sampleRows } from "./samples";

export default function Kit() {
  const lead = sampleLeads[1];
  return (
    <div className="mx-auto max-w-[1100px] space-y-8 px-6 py-8">
      <h1 className="font-display text-[32px]">Component kit (dev only)</h1>

      <Panel>
        <PanelHeader title="Day strip" />
        <div className="space-y-6 p-4">
          <DayStrip rows={lead.hotel.presence.map((p) => ({ platform: p.platform, slots: p.slots }))} />
          <DayStrip rows={sampleLeads[2].hotel.presence.map((p) => ({ platform: p.platform, slots: p.slots }))} showNow={false} />
          <DayStrip rows={sampleLeads[3].hotel.presence.map((p) => ({ platform: p.platform, slots: p.slots }))} showNow={false} />
          <DayStrip rows={[]} />
          <div className="flex flex-wrap gap-4">
            {sampleRows.map((r) => (
              <DayStripMini key={r.id} rows={rowStripRows(r)} />
            ))}
          </div>
        </div>
      </Panel>

      <Panel>
        <PanelHeader title="Score" />
        <div className="grid gap-6 p-4 md:grid-cols-2">
          <ScoreHero total={lead.score.total} raw={lead.score.raw} points={lead.score} tier={lead.score.tier} multiplier={lead.score.qualityMultiplier} reasons={lead.score.reasons} />
          <ScoreHero total={sampleLeads[10].score.total} raw={sampleLeads[10].score.raw} points={sampleLeads[10].score} tier={sampleLeads[10].score.tier} multiplier={0.5} reasons={sampleLeads[10].score.reasons} />
          <div className="flex flex-wrap items-center gap-4">
            {sampleRows.slice(0, 6).map((r) => (
              <ScoreCompact key={r.id} total={r.score} points={r} deprioritized={r.deprioritized} />
            ))}
            <TierBadge tier="A" />
            <TierBadge tier="B" />
            <TierBadge tier="C" />
          </div>
          <SegmentBar points={{ evidence: 0, location: 0, relationship: 0 }} />
        </div>
      </Panel>

      <Panel>
        <PanelHeader title="Presence" />
        <div className="space-y-4 p-4">
          <PresenceChips presence={lead.hotel.presence} napprStatus="via_aggregator" napprVia={lead.hotel.napprVia} />
          <PresenceChips presence={sampleLeads[3].hotel.presence} napprStatus="not_on_nappr" />
          <div className="flex flex-wrap gap-2">
            <NapprStatusBadge status="via_aggregator" />
            <NapprStatusBadge status="direct" />
            <NapprStatusBadge status="not_on_nappr" />
            <NapprStatusBadge status="via_aggregator" via="byhours" size="sm" />
            <NapprStatusBadge status="not_on_nappr" size="sm" />
          </div>
          <PresenceDots platforms={["dayuse", "daybreak", "direct"]} />
        </div>
      </Panel>

      <Panel>
        <PanelHeader title="Rows" />
        <ul className="divide-y divide-line">
          {sampleRows.slice(0, 4).map((r, i) => (
            <li key={r.id}>
              <LeadRowItem row={r} to="/kit" selected={i === 1} />
            </li>
          ))}
        </ul>
      </Panel>

      <Panel>
        <PanelHeader title="Badges and states" />
        <div className="flex flex-wrap items-center gap-2 p-4">
          {(["none", "draft", "approved", "skipped", "sent"] as const).map((s) => (
            <OutreachStatusBadge key={s} status={s} />
          ))}
          <RunStatusBadge status="running" />
          <RunStatusBadge status="done" />
          <RunStatusBadge status="error" />
          {(["fetch", "search", "integration", "browser", "enrich"] as const).map((s) => (
            <SurfaceBadge key={s} surface={s} />
          ))}
          {(["pending", "running", "done", "skipped", "error"] as const).map((s) => (
            <StepIcon key={s} status={s} />
          ))}
          <Badge tone="amber">Competitor opens earlier</Badge>
          <Button variant="primary">Primary</Button>
          <Button variant="good">Approve</Button>
          <Button>Secondary</Button>
          <Button variant="ghost">Ghost</Button>
          <Button loading>Loading</Button>
        </div>
        <div className="grid border-t border-line md:grid-cols-3">
          <SkeletonRows rows={3} />
          <EmptyState compact title="Empty state">
            Says what to do next.
          </EmptyState>
          <ErrorState compact error={new ApiError(0, "network", "x")} onRetry={() => {}} />
        </div>
      </Panel>
    </div>
  );
}
