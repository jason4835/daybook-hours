/**
 * /sheet/:hotelId: a hotel's day sheet exactly as the hotel would see it, inside the app, with a slim bar for going
 * back, printing and sharing.
 */
import { useEffect, useState } from "react";
import { ArrowLeft, Link2, Printer } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { useDaySheet, useSession, useSettings } from "@/api/hooks";
import { Badge, Button, ErrorState } from "@/components/ui";
import { isNoListing, SHEET_STRIP_SHARE, sheetStripName } from "@/components/sheet/DaySheetCard";
import { DaySheetSkeleton, DaySheetView } from "@/components/sheet/DaySheetView";
import { ShareControls } from "@/components/sheet/ShareControls";
import { cn } from "@/lib/format";

export default function SheetPreview() {
  const { hotelId = "" } = useParams();
  const q = useDaySheet(hotelId);
  const session = useSession();
  const settings = useSettings(!!session.data?.signedIn);
  const [shareOpen, setShareOpen] = useState(false);
  const sender = settings.data?.sender;
  const shared = !!q.data?.share;
  const name = q.data?.sheet.name;

  useEffect(() => {
    if (name) document.title = `${name}: day sheet · Daybook`;
  }, [name]);

  return (
    <div className="min-h-full">
      <div className="ds-no-print border-b border-line bg-surface">
        <div className="mx-auto flex max-w-[1100px] flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 md:px-8">
          <Link to={`/leads/${encodeURIComponent(hotelId)}`} className="inline-flex items-center gap-1 text-[13px] font-medium text-sky-ink hover:underline">
            <ArrowLeft className="size-4" aria-hidden /> Back to the lead
          </Link>
          <p className="text-[13px] text-muted">
            <span className="font-medium text-ink">Preview:</span> this is what the hotel would see
          </p>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {q.data ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => window.print()}>
                  <Printer className="size-4" aria-hidden /> Print
                </Button>
                <Button size="sm" variant={shareOpen ? "secondary" : "ghost"} aria-expanded={shareOpen} aria-controls="sheet-share" onClick={() => setShareOpen((v) => !v)}>
                  <Link2 className="size-4" aria-hidden /> Share
                  {shared ? (
                    <Badge tone="sky" className="ml-1 h-[18px] text-[11px]">
                      Link live
                    </Badge>
                  ) : null}
                </Button>
              </>
            ) : null}
          </div>
        </div>
        {q.data && shareOpen ? (
          <div id="sheet-share" className={cn("fade-in border-t border-line bg-paper")}>
            <div className="mx-auto max-w-[760px] px-4 py-4">
              <ShareControls hotelId={hotelId} canShare={q.data.canShare} share={q.data.share} />
            </div>
          </div>
        ) : null}
      </div>

      <div className="px-0 py-0 sm:px-6 sm:py-8 print:p-0">
        <div className="mx-auto max-w-[856px] bg-surface px-4 py-8 sm:rounded-[10px] sm:border sm:border-line sm:px-12 sm:py-12 print:border-0 print:p-0">
          {q.data ? (
            <DaySheetView sheet={q.data.sheet} sender={sender} mode="preview" guest={session.data?.signedIn === false} stripTransition={{ name: sheetStripName(hotelId), share: SHEET_STRIP_SHARE }} />
          ) : q.isError ? (
            isNoListing(q.error) ? (
              <div role="alert" className="py-14 text-center">
                <p className="text-[15px] font-semibold text-ink">This hotel has no public listings to build a sheet from.</p>
                <p className="mt-1 text-[13px] text-muted">
                  <Link className="link" to={`/leads/${encodeURIComponent(hotelId)}`}>
                    Back to the lead
                  </Link>
                </p>
              </div>
            ) : (
              <ErrorState error={q.error} title="The day sheet didn’t load" onRetry={() => void q.refetch()} />
            )
          ) : (
            <DaySheetSkeleton />
          )}
        </div>
      </div>
    </div>
  );
}
