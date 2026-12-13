import { Command } from "cmdk";
import { useState } from "react";
import { CornerDownRight, Download, Keyboard, MessageSquareText, Search } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { ZONES } from "@shared/constants";
import { exportCsvUrl } from "@/api/client";
import { useLeads, useSession } from "@/api/hooks";
import { paletteLinks, withBrush } from "@/lib/nav";
import { usePrefs } from "@/lib/prefs";
import { LUCY_LIMITS } from "@shared/lucy";
import { APP_NAV } from "./lucy/nav";
import { NapprStatusBadge } from "./Presence";
import { Kbd, Spinner } from "./ui";

const EMPTY = {};

export function CommandPalette({ open, onOpenChange, onShowShortcuts }: { open: boolean; onOpenChange: (o: boolean) => void; onShowShortcuts: () => void }) {
  const navigate = useNavigate();
  const { search } = useLocation();
  const leads = useLeads(EMPTY);
  const session = useSession();
  const links = paletteLinks(session.data?.showSuppliers);
  const shortcuts = usePrefs().shortcuts;
  const [query, setQuery] = useState("");
  const ask = query.trim().slice(0, LUCY_LIMITS.messageMax);
  const go = (to: string) => {
    onOpenChange(false);
    navigate(to);
  };
  const download = (status: "approved" | "all") => {
    onOpenChange(false);
    const a = document.createElement("a");
    a.href = exportCsvUrl(status);
    a.download = "";
    a.click();
  };

  return (
    <Command.Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) setQuery("");
        onOpenChange(o);
      }}
      label="Search or jump to"
      overlayClassName="fixed inset-0 z-40 bg-ink/25"
      contentClassName="fade-in fixed top-[12vh] left-1/2 z-50 w-[min(640px,calc(100vw-24px))] -translate-x-1/2 overflow-hidden rounded-[12px] border border-line bg-surface shadow-[0_16px_48px_rgba(12,26,43,0.18)]"
    >
      <div className="flex items-center gap-2 border-b border-line px-4">
        <Search className="size-4 text-muted" aria-hidden />
        <Command.Input value={query} onValueChange={setQuery} placeholder="Search hotels, pages and actions…" className="h-12 flex-1 rounded-md bg-transparent text-[15px] text-ink placeholder:text-muted outline-none focus-visible:outline-none" />
        <Kbd>Esc</Kbd>
      </div>
      <Command.List className="max-h-[min(420px,60vh)] overflow-y-auto p-1.5">
        <Command.Empty className="px-3 py-8 text-center text-[13px] text-muted">No hotel, page or action matches that.</Command.Empty>
        <Command.Group heading="Go to">
          {APP_NAV.map((n) => (
            <Command.Item key={n.to} value={`page ${n.label}`} onSelect={() => go(withBrush(n.to, search))} className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-[14px]">
              <n.icon className="mt-0.5 size-4 shrink-0 self-start text-muted" aria-hidden />
              {n.label}
              {shortcuts ? (
                // The same "G then T" keycaps as the rail shows on hover.
                <span className="ml-auto inline-flex items-center gap-1 text-[12px] font-normal text-muted">
                  <Kbd>G</Kbd>
                  then
                  <Kbd>{n.key.toUpperCase()}</Kbd>
                </span>
              ) : null}
            </Command.Item>
          ))}
        </Command.Group>
        <Command.Group heading="Views">
          {links.map((l) => (
            <Command.Item key={l.to} value={l.value} onSelect={() => go(withBrush(l.to, search))} className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-[14px]">
              <CornerDownRight className="mt-0.5 size-4 shrink-0 self-start text-muted" aria-hidden />
              {l.label}
            </Command.Item>
          ))}
        </Command.Group>
        <Command.Group heading="Actions">
          {/* With text typed, Lucy gets it as a request to review before sending; it always shows, whatever the filter. */}
          <Command.Item
            value="ask lucy agent prospects markets drafts"
            forceMount={!!ask}
            onSelect={() => {
              onOpenChange(false);
              setQuery("");
              navigate("/lucy", { state: { lucyDraft: ask } });
            }}
            className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-[14px]"
          >
            <MessageSquareText className="mt-0.5 size-4 shrink-0 self-start text-muted" aria-hidden />
            <span className="min-w-0 truncate">{ask ? `Ask Lucy: “${ask}”` : "Ask Lucy"}</span>
          </Command.Item>
          <Command.Item value="export approved csv download" onSelect={() => download("approved")} className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-[14px]">
            <Download className="mt-0.5 size-4 shrink-0 self-start text-muted" aria-hidden />
            Export approved leads (CSV)
          </Command.Item>
          <Command.Item value="export all csv download" onSelect={() => download("all")} className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-[14px]">
            <Download className="mt-0.5 size-4 shrink-0 self-start text-muted" aria-hidden />
            Export all leads (CSV)
          </Command.Item>
          <Command.Item
            value="keyboard shortcuts help"
            onSelect={() => {
              onOpenChange(false);
              onShowShortcuts();
            }}
            className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-[14px]"
          >
            <Keyboard className="mt-0.5 size-4 shrink-0 self-start text-muted" aria-hidden />
            Keyboard shortcuts
          </Command.Item>
        </Command.Group>
        <Command.Group heading={leads.data ? `Leads · ${leads.data.total}` : "Leads"}>
          {leads.isLoading ? (
            <div className="flex items-center gap-2 px-3 py-3 text-[13px] text-muted">
              <Spinner /> Loading leads…
            </div>
          ) : null}
          {leads.data?.leads.map((l) => (
            <Command.Item
              key={l.id}
              value={`${l.name} ${l.zoneLabel} ${l.brandName ?? ""} ${l.id}`}
              onSelect={() => go(withBrush(`/leads/${l.id}`, search))}
              className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-3 py-1.5 text-[14px]"
            >
              <span className="w-7 text-right text-[13px] font-semibold tnum">{l.score}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate" title={l.name}>{l.name}</span>
                <span className="block text-[12px] text-muted">{ZONES[l.zone]?.label ?? l.zoneLabel}</span>
              </span>
              <NapprStatusBadge status={l.napprStatus} via={l.napprVia} size="sm" />
            </Command.Item>
          ))}
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}
