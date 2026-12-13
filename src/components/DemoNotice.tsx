/**
 * Demo mode honesty. The Nappr side of every comparison is then Nappr's public New York page, which shows only part of
 * the inventory Nappr carries, so some "Not on Nappr" hotels are in fact on Nappr. Say so once, quietly.
 */
import { Info } from "lucide-react";
import { Link } from "react-router-dom";
import { useInventory, useSession } from "@/api/hooks";
import { cn, count } from "@/lib/format";
import { formatLocalDate, nyParts } from "@/lib/time";

/** Title for the "Not on Nappr" badge in demo mode. */
export const DEMO_NOT_ON_NAPPR_TITLE =
  "Not on Nappr’s public New York page. In demo mode that page is the only Nappr source, so a hotel Nappr carries but did not show that day also reads “Not on Nappr”.";

/**
 * One sentence that fits wherever a Nappr count appears, the market clock included:
 * "Nappr's side here is its public New York page of Dec 11: 74 hotels."
 */
export function demoNapprSideText(hotels?: number, date?: string): string {
  const page = `Nappr’s side here is its public New York page${date ? ` of ${date}` : ""}`;
  return hotels ? `${page}: ${count(hotels)} hotels.` : `${page}.`;
}

export function useIsDemo(): boolean {
  const s = useSession();
  return s.data?.mode === "demo";
}

export function DemoInventoryNotice({ className }: { className?: string }) {
  const session = useSession();
  const demo = session.data?.mode === "demo";
  const inv = useInventory(demo);
  if (!demo) return null;
  const d = inv.data;
  return (
    <p role="note" className={cn("flex items-start gap-2 text-[12px] text-muted", className)}>
      <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <span>
        {demoNapprSideText(d?.hotels, d?.capturedAt ? formatLocalDate(nyParts(new Date(d.capturedAt)).date) : undefined)} Hotels Nappr carries but did not show there
        count as not on Nappr.
        {session.data?.privateAvailable ? (
          <>
            {" "}
            <Link to="/settings#account" className="link">
              Sign in under Settings
            </Link>{" "}
            to compare against the full inventory.
          </>
        ) : null}
      </span>
    </p>
  );
}
