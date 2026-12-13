/**
 * "This deploy" on Runs: what the build checked before Netlify published it. The record lives in the deploy's own
 * Blobs store, so a deploy preview shows its own checks and a rollback shows the checks of the deploy it went back to.
 */
import { CircleX } from "lucide-react";
import type { DeployCheck, DeployStatus } from "@shared/api";
import { cn, count } from "@/lib/format";
import { platformLabel } from "@/lib/platform";
import { formatLocalDate, formatWhenNY } from "@/lib/time";
import { Panel, PanelHeader } from "./ui";

const CONTEXT_LABEL: Record<string, string> = {
  production: "production",
  "deploy-preview": "a deploy preview",
  "branch-deploy": "a branch deploy",
};

export const CHECK_LABEL: Record<DeployCheck["id"], string> = {
  dataset: "Dataset",
  sources: "Sources",
  guest_privacy: "Hotel staff hidden from guests",
  no_commission: "No commission fields",
};

/** "Built Dec 13, 7:10am from main at 207e585 for production." */
export function builtLine(status: DeployStatus, now = new Date()): string {
  const { context, branch, commit } = status.deploy;
  const from = branch ? ` from ${branch}${commit ? ` at ${commit.slice(0, 7)}` : ""}` : commit ? ` at ${commit.slice(0, 7)}` : "";
  const forWhat = context ? ` for ${CONTEXT_LABEL[context] ?? context}` : "";
  return `Built ${formatWhenNY(status.checkedAt, now)}${from}${forWhat}.`;
}

/** "Bundled dataset: read Dec 12 by a live crawl, 288 hotels and 288 leads, 16 decision-makers at 12 hotels." */
export function datasetLine(d: DeployStatus["dataset"]): string {
  const how = d.trigger === "seed" || d.trigger === undefined ? (d.keyless ? "from saved pages" : "by a live crawl") : d.keyless ? "by a keyless crawl" : "by a live crawl";
  const people = d.people ? `, ${count(d.people)} decision-makers at ${count(d.peopleHotels)} hotels` : "";
  return `Bundled dataset: read ${formatLocalDate(d.snapshotDate)} ${how}, ${count(d.hotels)} hotels and ${count(d.leads)} leads${people}.`;
}

export function sourcesLine(d: DeployStatus["dataset"]): string {
  const read = d.sources.filter((s) => s.ok).map((s) => platformLabel(s.platform));
  const failed = d.sources.filter((s) => !s.ok).map((s) => platformLabel(s.platform));
  return `Read: ${read.join(", ") || "none"}.${failed.length ? ` Not read: ${failed.join(", ")}.` : ""}`;
}

export function DeployPanel({ status, now = new Date() }: { status: DeployStatus | null; now?: Date }) {
  const passed = status ? status.checks.filter((c) => c.ok).length : 0;
  return (
    <Panel aria-labelledby="deploy-h" className="mb-6">
      <PanelHeader
        id="deploy-h"
        title="This deploy"
        meta={status ? `${passed} of ${status.checks.length} checks passed` : undefined}
      />
      {!status ? (
        <p className="px-4 py-3 text-[13px] text-muted">
          No build record here. On Netlify, every build checks the dataset it ships before the deploy is published, and records the result with that deploy.
        </p>
      ) : (
        <div className="space-y-3 px-4 py-3">
          <div className="space-y-0.5 text-[13px]">
            <p className="text-ink">{builtLine(status, now)}</p>
            <p className="text-ink-2 tnum">{datasetLine(status.dataset)}</p>
            <p className="text-[12px] text-muted">{sourcesLine(status.dataset)}</p>
          </div>
          <ul className="grid gap-x-6 gap-y-1.5 md:grid-cols-2">
            {status.checks.map((c) => (
              // A passed check is plain text; only a failed one gets colour and an icon. (A served deploy has passed
              // them all, since a failure stops the build, but a local `npm run deploy-check` record may not.)
              <li key={c.id} className="text-[13px]">
                <span className={cn("inline-flex items-center gap-1.5 font-medium", c.ok ? "text-ink" : "text-bad")}>
                  {c.ok ? null : <CircleX className="size-4 shrink-0" aria-hidden />}
                  {CHECK_LABEL[c.id]}
                  {c.ok ? null : <span className="sr-only">(failed)</span>}
                </span>
                <span className="block text-[12px] text-muted tnum">{c.detail}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}
