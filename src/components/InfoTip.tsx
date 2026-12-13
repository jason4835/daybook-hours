/**
 * A small "i" button that holds fine print off the page. A Radix Popover rather than a tooltip, so it opens on a tap
 * and may one day hold a link: click, Enter or Space opens it; Escape or a click outside closes it and focus returns
 * to the button.
 */
import * as Popover from "@radix-ui/react-popover";
import { Info } from "lucide-react";
import type { ReactNode } from "react";

export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={label}
        // size-6: the 24 px minimum target.
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-faint hover:bg-hover hover:text-ink data-[state=open]:text-ink"
      >
        <Info className="size-3.5" aria-hidden />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={label}
          side="top"
          sideOffset={6}
          collisionPadding={12}
          className="fade-in z-50 max-w-[320px] rounded-lg bg-ink px-3 py-2 text-[12px] leading-snug text-white shadow-[0_6px_20px_rgba(12,26,43,0.18)] [&_a]:text-white [&_a]:underline"
        >
          {children}
          <Popover.Arrow className="fill-ink" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
