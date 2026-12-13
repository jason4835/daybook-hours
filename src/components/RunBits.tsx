import { Check, CircleDashed, CircleMinus, LoaderCircle, X } from "lucide-react";
import type { Run, StepStatus, StringSurface } from "@shared/types";
import { cn } from "@/lib/format";
import { Badge } from "./ui";

/** A run's status is a state someone acts on, so it keeps its box. */
export function RunStatusBadge({ status }: { status: Run["status"] }) {
  switch (status) {
    case "running":
      return (
        <Badge boxed tone="neutral">
          <span aria-hidden className="pulse-dot size-1.5 rounded-full bg-ink" /> Running
        </Badge>
      );
    case "queued":
      return (
        <Badge boxed tone="neutral">
          Queued
        </Badge>
      );
    case "error":
      return (
        <Badge boxed tone="bad">
          <X className="size-3" aria-hidden strokeWidth={3} /> Failed
        </Badge>
      );
    default:
      return (
        <Badge boxed tone="good">
          <Check className="size-3" aria-hidden strokeWidth={3} /> Done
        </Badge>
      );
  }
}

export const STEP_STATUS_LABEL: Record<StepStatus, string> = {
  pending: "Waiting",
  running: "Running",
  done: "Done",
  skipped: "Skipped",
  error: "Failed",
};

/** A 14 px glyph, no circle, centred in a 24 px column on the first line of the step (20 px line box). */
export function StepIcon({ status, className }: { status: StepStatus; className?: string }) {
  const base = cn("flex h-5 w-6 items-center justify-center", className);
  switch (status) {
    case "done":
      return (
        <span className={cn(base, "text-ink")}>
          <Check className="size-3.5" aria-hidden strokeWidth={3} />
        </span>
      );
    case "running":
      return (
        <span className={cn(base, "text-ink")}>
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden strokeWidth={2.5} />
        </span>
      );
    case "error":
      return (
        <span className={cn(base, "text-bad")}>
          <X className="size-3.5" aria-hidden strokeWidth={3} />
        </span>
      );
    case "skipped":
      return (
        <span className={cn(base, "text-muted")}>
          <CircleMinus className="size-3.5" aria-hidden />
        </span>
      );
    default:
      return (
        <span className={cn(base, "text-muted")}>
          <CircleDashed className="size-3.5" aria-hidden />
        </span>
      );
  }
}

export const SURFACE_LABEL: Record<StringSurface, string> = {
  fetch: "Fetch",
  search: "Search",
  integration: "Integration",
  browser: "Browser",
  enrich: "Enrich",
};

export function SurfaceBadge({ surface }: { surface: StringSurface }) {
  return <span className="text-[12px] whitespace-nowrap text-ink-2">{SURFACE_LABEL[surface] ?? SURFACE_LABEL.fetch}</span>;
}
