/**
 * The "Day sheet" card in the lead detail pane: the hotel's replies, a link to the full sheet and the share
 * controls (the hour strip is already on the page, under "Where it sells daytime stays"). Loads on its own, so the rest of the pane works when it fails.
 */
import type { MouseEvent, ViewTransitionClass } from "react";
import { FileText, RefreshCw } from "lucide-react";
import type { DaySheetResponse } from "@shared/api";
import type { DaySheetReply } from "@shared/types";
import { errorMessage, useDaySheet } from "@/api/hooks";
import { ApiError } from "@/api/client";
import { Block, BlockHeader, Button, ButtonLink, Skeleton } from "../ui";
import { FollowUps } from "./FollowUps";
import { ShareControls, ShareControlsView, type ShareControlsViewProps } from "./ShareControls";
import { replyLine } from "./sheetText";
import "./view-transitions.css";

const MAX_REPLIES = 3;

/** Replies from the hotel, newest first (the API orders them; sorted again so the order never depends on it). */
export function RepliesList({ replies }: { replies: DaySheetReply[] }) {
  if (!replies.length) return null;
  const sorted = [...replies].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const shown = sorted.slice(0, MAX_REPLIES);
  const earlier = sorted.length - shown.length;
  return (
    <section aria-label="Replies from the hotel" className="rounded-lg border border-sky-line bg-sky-wash/60 px-3 py-2.5">
      <ul className="space-y-2">
        {shown.map((r) => (
          <li key={r.id} className="text-[13px] text-ink">
            <span className="font-medium tnum">{replyLine(r)}</span>
            {r.message?.trim() ? <p className="mt-0.5 whitespace-pre-line text-ink-2">“{r.message.trim()}”</p> : null}
          </li>
        ))}
      </ul>
      {earlier > 0 ? <p className="mt-1.5 text-[12px] text-muted">and {earlier} earlier</p> : null}
    </section>
  );
}

/** GET /api/sheet/:hotelId answers 404 `no_public_listing` for a hotel with nothing public to build from. */
export function isNoListing(e: unknown): boolean {
  return e instanceof ApiError && e.code === "no_public_listing";
}

/**
 * The one view transition in the app: "Open sheet" grows the compact strip into the sheet's full strip. Only a
 * navigation tagged TO_SHEET plays it; every other router transition (j/k, filters, Back) resolves to none.
 */
export const TO_SHEET = "to-sheet";
export const SHEET_STRIP_SHARE: ViewTransitionClass = { [TO_SHEET]: "sheet-strip-morph", default: "none" };
export const sheetStripName = (hotelId: string) => `sheet-strip-${hotelId}`;

/** Clicks the browser should handle itself: new tab or window, download, a non-primary button, or already handled. */
export function letBrowserHandleClick(e: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented">): boolean {
  return e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
}

/** The /sheet route's chunk, by the same specifier the router lazy-loads, so a click finds it loaded. */
const preloadSheetRoute = () => void import("@/routes/SheetPreview").catch(() => {});

type CardState =
  | { status: "loading" }
  | { status: "error"; error: unknown; onRetry?: () => void }
  | { status: "ready"; data: DaySheetResponse };

/** Takes its state as a prop, so each state can be rendered in tests (inside a router: it uses `<ButtonLink>`). `share` overrides the wired share controls. */
export function DaySheetCardView({ hotelId, state, share }: { hotelId: string; state: CardState; share?: Omit<ShareControlsViewProps, "canShare" | "share"> }) {
  const notFound = state.status === "error" && isNoListing(state.error);
  const sheetHref = `/sheet/${encodeURIComponent(hotelId)}`;
  return (
    <Block aria-labelledby="sheet-card-h" aria-busy={state.status === "loading" || undefined}>
      <BlockHeader
        id="sheet-card-h"
        title="Day sheet"
        actions={
          state.status === "ready" ? (
            <ButtonLink to={sheetHref} size="sm" variant="secondary" onPointerEnter={preloadSheetRoute} onFocus={preloadSheetRoute}>
              <FileText className="size-3.5" aria-hidden /> Preview sheet
            </ButtonLink>
          ) : null
        }
      />
      {state.status === "loading" ? (
        <div role="status" aria-label="Loading the day sheet">
          <Skeleton className="h-9 w-32" />
        </div>
      ) : state.status === "error" ? (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
          <span className="min-w-0 flex-1 text-ink-2">
            {notFound ? "This hotel has no public listings to build a sheet from." : `The day sheet didn’t load. ${errorMessage(state.error)}`}
          </span>
          {!notFound && state.onRetry ? (
            <Button size="sm" onClick={state.onRetry}>
              <RefreshCw className="size-3.5" aria-hidden /> Try again
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="space-y-4">
          <RepliesList replies={state.data.replies ?? []} />
          {share ? (
            <ShareControlsView canShare={state.data.canShare} share={state.data.share} {...share} />
          ) : (
            <ShareControls hotelId={hotelId} canShare={state.data.canShare} share={state.data.share} />
          )}
          {state.data.followUp ? <FollowUps hotelId={hotelId} view={state.data.followUp} /> : null}
        </div>
      )}
    </Block>
  );
}

export function DaySheetCard({ hotelId }: { hotelId: string }) {
  const q = useDaySheet(hotelId);
  const state: CardState = q.data
    ? { status: "ready", data: q.data }
    : q.isError
      ? { status: "error", error: q.error, onRetry: () => void q.refetch() }
      : { status: "loading" };
  return <DaySheetCardView hotelId={hotelId} state={state} />;
}
