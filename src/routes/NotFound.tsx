import { Link } from "react-router-dom";
import { ChevronRight } from "lucide-react";
import { StatusMessage } from "@/components/ui";
import { APP_PRIMARY_NAV } from "@/components/lucy/nav";

/** What each main page is for, so a dead link still leads somewhere useful. */
const WHAT: Record<string, string> = {
  "/": "What needs doing next, and what changed since the last crawl",
  "/leads": "Every hotel to win, ranked, with drafts to approve",
  "/radar": "Day rooms other sites sell, by hour, price and area",
  "/runs": "Each crawl, what it found, and the weekly brief",
  "/lucy": "Ask for prospects, markets or drafts",
};

export default function NotFound() {
  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 md:px-8 md:py-8">
      <div className="max-w-[640px]">
        <StatusMessage label="Page not found" title="There’s no page at this address">
          The link may be old, or the lead may have dropped out of the latest crawl.
        </StatusMessage>
        <nav aria-label="Pages" className="mt-8">
          <ul className="divide-y divide-line overflow-hidden rounded-[12px] border border-line bg-surface">
            {APP_PRIMARY_NAV.map((n) => (
              <li key={n.to}>
                <Link to={n.to} className="group flex items-center gap-3 px-4 py-3 transition-colors duration-150 hover:bg-hover">
                  <n.icon className="size-[18px] shrink-0 text-muted group-hover:text-ink-2" strokeWidth={1.9} aria-hidden />
                  <span className="min-w-0">
                    <span className="block text-[14px] font-medium text-ink">{n.label}</span>
                    {WHAT[n.to] ? <span className="block text-[13px] text-muted">{WHAT[n.to]}</span> : null}
                  </span>
                  <ChevronRight className="ml-auto size-4 shrink-0 text-faint group-hover:text-ink-2" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}
