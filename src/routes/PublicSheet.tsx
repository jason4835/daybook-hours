/**
 * /d/:token: the page a hotel opens from a shared link. No app chrome, no session, not indexed.
 */
import { useEffect } from "react";
import { useParams } from "react-router-dom";
import { ApiError } from "@/api/client";
import { usePublicSheet } from "@/api/hooks";
import { ErrorState } from "@/components/ui";
import { DaySheetSkeleton, DaySheetView } from "@/components/sheet/DaySheetView";

/** Sets the tab title and a robots noindex tag while the page is mounted, and puts both back after. */
function usePageMeta(title: string) {
  useEffect(() => {
    const prev = document.title;
    document.title = title;
    return () => {
      document.title = prev;
    };
  }, [title]);
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "robots";
    meta.content = "noindex";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
}

export function isGone(e: unknown): boolean {
  return e instanceof ApiError && e.status === 404 && !e.unreachable;
}

export function SheetGone() {
  return (
    <div role="alert" className="mx-auto max-w-[46ch] py-16 text-center">
      <p className="font-display text-[24px] leading-tight text-ink">This link is no longer active.</p>
      <p className="mt-2 text-[15px] text-ink-2">Ask the person who sent it for a new one.</p>
    </div>
  );
}

export default function PublicSheet() {
  const { token } = useParams();
  const q = usePublicSheet(token);
  usePageMeta(q.data ? `${q.data.sheet.name}: daytime hours` : "Daytime hours");

  return (
    <main className="min-h-dvh bg-paper px-0 pb-24 sm:px-6 sm:pt-10 print:bg-white print:p-0">
      <div className="mx-auto max-w-[856px] bg-surface px-4 py-8 sm:rounded-[10px] sm:border sm:border-line sm:px-12 sm:py-12 print:border-0 print:p-0">
        {!token || isGone(q.error) ? (
          <SheetGone />
        ) : q.data ? (
          <DaySheetView sheet={q.data.sheet} sender={q.data.sender} note={q.data.note} mode="public" token={token} />
        ) : q.isError ? (
          <ErrorState error={q.error} title="This page didn’t load" onRetry={() => void q.refetch()} />
        ) : (
          <DaySheetSkeleton />
        )}
      </div>
    </main>
  );
}
