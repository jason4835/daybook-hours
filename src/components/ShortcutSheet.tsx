import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { Link } from "react-router-dom";
import { modKey } from "@/lib/keys";
import { usePrefs } from "@/lib/prefs";
import { APP_NAV } from "./lucy/nav";
import { IconButton, Kbd } from "./ui";

export const SHORTCUT_GROUPS: { title: string; items: [string[], string][] }[] = [
  {
    title: "Anywhere",
    items: [
      [[modKey, "K"], "Search leads, jump to a page, export"],
      [["?"], "Show this sheet"],
      ...APP_NAV.map((n): [string[], string] => [["g", n.key], `Go to ${n.label}`]),
    ],
  },
  {
    title: "Clock",
    items: [
      [["h"], "Focus the market clock"],
      [["←", "→"], "Move one hour"],
      [["Shift", "←", "→"], "Widen or narrow the stretch"],
      [["Enter"], "Brush the selected hours"],
      [["Esc"], "Clear the stretch"],
    ],
  },
  {
    title: "Leads",
    items: [
      [["j"], "Next lead"],
      [["k"], "Previous lead"],
      [["/"], "Search leads"],
      [["e"], "Edit the email"],
      [["a"], "Approve the draft"],
      [["s"], "Skip this lead"],
      [["Esc"], "Leave a text field"],
    ],
  },
];

export function ShortcutSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const shortcuts = usePrefs().shortcuts;
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink/25 fade-in" />
        <Dialog.Content className="fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-32px)] w-[min(640px,calc(100vw-32px))] overflow-y-auto -translate-x-1/2 -translate-y-1/2 rounded-[12px] border border-line bg-surface p-5 shadow-[0_16px_48px_rgba(12,26,43,0.16)]">
          <div className="flex items-start">
            <Dialog.Title className="font-display text-[22px]">Keyboard shortcuts</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton label="Close" className="-mt-1 -mr-1 ml-auto">
                <X className="size-4" aria-hidden />
              </IconButton>
            </Dialog.Close>
          </div>
          <Dialog.Description className="mt-1 text-[13px] text-muted">
            {shortcuts ? (
              "Single keys work when you are not typing in a field."
            ) : (
              <>
                Single-key shortcuts are off; only {modKey}K and Esc work.{" "}
                <Link to="/settings#preferences" className="link" onClick={() => onOpenChange(false)}>
                  Turn them on under Settings
                </Link>
                .
              </>
            )}
          </Dialog.Description>
          <div className="mt-4 grid gap-6 sm:grid-cols-2">
            {SHORTCUT_GROUPS.map((g) => (
              <div key={g.title}>
                <h3 className="mb-2 text-[12px] font-medium text-muted">{g.title}</h3>
                <dl className="space-y-1.5">
                  {g.items.map(([keys, label]) => (
                    <div key={label} className="flex items-center justify-between gap-3">
                      <dt className="text-[13px] text-ink-2">{label}</dt>
                      <dd className="flex shrink-0 gap-1">
                        {keys.map((k, i) => (
                          <Kbd key={i}>{k}</Kbd>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
