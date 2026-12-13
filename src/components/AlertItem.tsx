import { Link } from "react-router-dom";
import type { Alert, Severity } from "@shared/types";
import { cn } from "@/lib/format";
import { ExternalLink } from "./ui";

const SEV: Record<Severity, { label: string; cls: string }> = {
  high: { label: "High", cls: "text-bad" },
  medium: { label: "Medium", cls: "text-warn" },
  low: { label: "Low", cls: "text-muted" },
};

export function SeverityMark({ severity }: { severity: Severity }) {
  const s = SEV[severity];
  return <span className={cn("text-[12px] font-semibold", s.cls)}>{s.label}</span>;
}

/**
 * One alert: its severity, then its title (which already says what changed, where and by how much), as the link to the
 * lead when there is one, with the source on the right. The type, platform and prices live in the title, not repeated.
 */
export function AlertItem({ alert }: { alert: Alert }) {
  return (
    <li className="flex items-baseline gap-3 px-4 py-3">
      <div className="w-14 shrink-0">
        <SeverityMark severity={alert.severity} />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[14px] leading-snug text-ink">
          {alert.hotelId ? (
            <Link to={`/leads/${alert.hotelId}`} className="-my-1 inline-block py-1 underline-offset-4 hover:underline">
              {alert.title}
            </Link>
          ) : (
            alert.title
          )}
        </p>
        {alert.detail ? <p className="mt-0.5 text-[13px] text-muted">{alert.detail}</p> : null}
      </div>
      {alert.sourceUrl ? <ExternalLink href={alert.sourceUrl} className="shrink-0 text-[12px]">Source</ExternalLink> : null}
    </li>
  );
}
