import { useRouteError } from "react-router-dom";
import { RefreshCw } from "lucide-react";
import { Button, ButtonLink, StatusMessage } from "@/components/ui";
import { StandaloneFrame } from "@/components/AppShell";

/** A lazily loaded chunk that is gone, typically because a deploy replaced it while the tab was open. */
function isStaleChunk(error: unknown): boolean {
  return /dynamically imported module|Importing a module script failed|Loading chunk/i.test((error as Error | undefined)?.message ?? "");
}

/**
 * Shown when a screen fails to load or throws while rendering: inside the app shell, laid out like any page, or, with
 * `standalone` (the shell itself failed), in the sign-in page's frame.
 */
export function RouteError({ standalone }: { standalone?: boolean }) {
  const error = useRouteError() as Error | undefined;
  const chunk = isStaleChunk(error);
  const message = (
    <StatusMessage
      alert
      label={chunk ? "New version" : "Something went wrong"}
      title={chunk ? "Daybook was updated while this tab was open" : "This screen hit a problem"}
      actions={
        <>
          <Button variant="primary" onClick={() => window.location.reload()}>
            <RefreshCw className="size-4" aria-hidden /> Reload
          </Button>
          {/* Outside the shell a link would land on the same failure; reloading is the way on. */}
          {standalone ? null : <ButtonLink to="/">Go to Today</ButtonLink>}
        </>
      }
    >
      {chunk ? "Reload to get the latest version. Nothing you saved is lost." : "Reloading usually fixes it. Your drafts and approvals are saved on the server."}
    </StatusMessage>
  );
  if (standalone) return <StandaloneFrame>{message}</StandaloneFrame>;
  return <div className="mx-auto max-w-[1400px] px-4 py-6 md:px-8 md:py-8">{message}</div>;
}

/**
 * The public day sheet's own error page. A hotel manager reads it, so it says nothing about the app (no Today, no
 * drafts or approvals), and it sits on the sheet's paper like the page it replaces.
 */
export function PublicSheetErrorView({ staleChunk }: { staleChunk: boolean }) {
  return (
    <main className="min-h-dvh bg-paper px-0 pb-24 sm:px-6 sm:pt-10">
      <div role="alert" className="mx-auto max-w-[856px] bg-surface px-4 py-16 text-center sm:rounded-[10px] sm:border sm:border-line sm:px-12">
        <p className="font-display text-[24px] leading-tight text-ink">This page didn’t load.</p>
        <p className="mx-auto mt-2 max-w-[46ch] text-[15px] text-ink-2">
          {staleChunk ? "It was updated while it was open. Reload to see it." : "Reload to try again. If it still doesn’t load, ask the person who sent the link."}
        </p>
        <Button className="mt-5" variant="secondary" onClick={() => window.location.reload()}>
          <RefreshCw className="size-4" aria-hidden /> Reload
        </Button>
      </div>
    </main>
  );
}

export function PublicSheetError() {
  return <PublicSheetErrorView staleChunk={isStaleChunk(useRouteError())} />;
}
