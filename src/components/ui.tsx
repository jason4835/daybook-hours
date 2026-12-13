import * as RTooltip from "@radix-ui/react-tooltip";
import { ArrowUpRight, LoaderCircle, RefreshCw } from "lucide-react";
import { forwardRef, useRef, type ComponentPropsWithoutRef, type KeyboardEvent, type ReactNode } from "react";
import { Link, type LinkProps } from "react-router-dom";
import { ApiError } from "@/api/client";
import { cn } from "@/lib/format";
import { usePrefs } from "@/lib/prefs";

// ---------------------------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------------------------

type Variant = "primary" | "secondary" | "ghost" | "danger" | "good";
type Size = "sm" | "md";

const base =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium transition-colors duration-150 ease-out disabled:cursor-not-allowed select-none";
const variants: Record<Variant, string> = {
  // Disabled primary: grey, not a faded blue (blue means "act here").
  primary: "bg-sky text-white hover:bg-[#0b6a9e] active:bg-[#095f8c] font-semibold disabled:bg-line disabled:text-muted disabled:opacity-100",
  secondary: "bg-surface text-ink border border-line-strong hover:bg-hover disabled:opacity-50",
  ghost: "text-ink-2 hover:bg-hover hover:text-ink disabled:opacity-50",
  danger: "bg-surface text-bad border border-line-strong hover:bg-bad-wash disabled:opacity-50",
  good: "bg-good text-white hover:bg-[#126640] font-semibold disabled:opacity-50",
};
const sizes: Record<Size, string> = {
  sm: "h-8 px-3 text-[13px]",
  md: "h-9 px-4 text-sm",
};

export function buttonClass(variant: Variant = "secondary", size: Size = "md", extra?: string) {
  return cn(base, variants[variant], sizes[size], extra);
}

export const Button = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<"button"> & { variant?: Variant; size?: Size; loading?: boolean; kbd?: string }
>(function Button({ variant = "secondary", size = "md", loading, kbd, className, children, disabled, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className={buttonClass(variant, size, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      aria-keyshortcuts={kbd?.toLowerCase()}
      {...rest}
    >
      {loading ? <LoaderCircle className="size-4 animate-spin" aria-hidden /> : null}
      {children}
      {kbd ? (
        <Kbd className="ml-1 hidden md:inline-flex" aria-hidden>
          {kbd}
        </Kbd>
      ) : null}
    </button>
  );
});

export function ButtonLink({ variant = "secondary", size = "md", className, ...rest }: LinkProps & { variant?: Variant; size?: Size }) {
  return <Link className={buttonClass(variant, size, className)} {...rest} />;
}

export const IconButton = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<"button"> & { label: string; size?: Size }>(
  function IconButton({ label, size = "md", className, children, ...rest }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        aria-label={label}
        title={label}
        className={cn(
          "inline-flex items-center justify-center rounded-lg text-ink-2 hover:bg-hover hover:text-ink transition-colors",
          size === "sm" ? "size-8" : "size-9",
          className,
        )}
        {...rest}
      >
        {children}
      </button>
    );
  },
);

export function Kbd({ children, className, "aria-hidden": ariaHidden }: { children: ReactNode; className?: string; "aria-hidden"?: boolean }) {
  return (
    <kbd
      aria-hidden={ariaHidden}
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded border border-line-strong bg-surface px-1 font-sans text-[11px] font-medium text-muted",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

// ---------------------------------------------------------------------------------------------
// Surfaces
// ---------------------------------------------------------------------------------------------

export function Panel({ className, children, ...rest }: ComponentPropsWithoutRef<"section">) {
  return (
    <section className={cn("panel rounded-[10px] border border-line bg-surface", className)} {...rest}>
      {children}
    </section>
  );
}

export function PanelHeader({ title, meta, actions, id, className }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode; id?: string; className?: string }) {
  return (
    <header className={cn("flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-3", className)}>
      <h2 id={id} className="text-[13px] font-semibold tracking-[0.01em] text-ink">
        {title}
      </h2>
      {meta ? <div className="text-[13px] text-muted tnum">{meta}</div> : null}
      {actions ? <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">{actions}</div> : null}
    </header>
  );
}

/**
 * A section that sits directly on the page: a rule above, a heading, no box. This is the default way to divide a
 * screen. Use Panel only where the content needs a surface of its own (a table, a map, a form on the paper background).
 * Content inside a Block has no horizontal padding, so it shares the page's left and right edges.
 */
export function Block({ className, children, rule = true, ...rest }: ComponentPropsWithoutRef<"section"> & { /** false where a rule already sits directly above, such as a tab bar */ rule?: boolean }) {
  return (
    <section className={cn(rule && "border-t border-line-strong pt-5", className)} {...rest}>
      {children}
    </section>
  );
}

export function BlockHeader({ title, meta, actions, id, className }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode; id?: string; className?: string }) {
  return (
    <header className={cn("mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1", className)}>
      <h2 id={id} className="font-display text-[19px] leading-tight text-ink">
        {title}
      </h2>
      {meta ? <div className="text-[13px] text-muted tnum">{meta}</div> : null}
      {actions ? <div className="ml-auto flex items-center gap-2 self-center">{actions}</div> : null}
    </header>
  );
}

export function PageHeader({ title, sub, actions }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="font-display text-[28px] leading-tight text-ink">{title}</h1>
        {sub ? <p className="mt-1 max-w-[72ch] text-[14px] text-muted">{sub}</p> : null}
      </div>
      {actions ? <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/**
 * A page that is only a message (no page at this address, a screen that failed, sign-in unavailable): a short label,
 * the title at page-header size, a line of explanation and the way on. Callers place it in the page's own frame.
 */
export function StatusMessage({ label, title, children, actions, alert }: { label: string; title: ReactNode; children?: ReactNode; actions?: ReactNode; alert?: boolean }) {
  return (
    <div role={alert ? "alert" : undefined}>
      <p className="text-[13px] font-medium text-sky-ink">{label}</p>
      <h1 className="mt-2 font-display text-[28px] leading-tight text-ink">{title}</h1>
      {children ? <div className="mt-2 max-w-[60ch] text-[15px] leading-relaxed text-ink-2">{children}</div> : null}
      {actions ? <div className="mt-6 flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Badges
// ---------------------------------------------------------------------------------------------

type Tone = "neutral" | "sky" | "good" | "bad" | "warn" | "ink" | "amber";
/** Boxed: a state someone acts on (Nappr status, outreach status, run status, the app's mode). */
const boxedTones: Record<Tone, string> = {
  neutral: "bg-hover text-ink-2 border-line",
  sky: "bg-sky-wash text-sky-ink border-sky-line",
  good: "bg-good-wash text-good border-[#bfe3cd]",
  bad: "bg-bad-wash text-bad border-[#f4c7c1]",
  warn: "bg-warn-wash text-warn border-[#f6d9ad]",
  amber: "bg-amber-wash text-amber-ink border-[#f6d9ad]",
  ink: "bg-ink text-white border-ink",
};
/** Plain: every other state is coloured text, no box. */
const textTones: Record<Tone, string> = {
  neutral: "text-muted",
  sky: "text-sky-ink",
  good: "text-good",
  bad: "text-bad",
  warn: "text-amber-ink",
  amber: "text-amber-ink",
  ink: "text-ink",
};

export function Badge({
  tone = "neutral",
  boxed = false,
  children,
  className,
  tip,
}: {
  tone?: Tone;
  /** Keep the box only for a state someone acts on. */
  boxed?: boolean;
  children: ReactNode;
  className?: string;
  /** An explanation for the shared hover layer (HoverTips), also read out by screen readers. */
  tip?: string;
}) {
  return (
    <span
      data-tip={tip}
      aria-description={tip}
      className={cn(
        "inline-flex items-center gap-1 text-[12px] font-medium whitespace-nowrap",
        boxed ? cn("h-6 rounded-md border px-2", boxedTones[tone]) : textTones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Dot({ className }: { className?: string }) {
  return <span aria-hidden className={cn("inline-block size-1.5 rounded-full", className)} />;
}

// ---------------------------------------------------------------------------------------------
// Loading, empty, error
// ---------------------------------------------------------------------------------------------

export function Skeleton({ className, style }: { className?: string; style?: React.CSSProperties }) {
  return <div aria-hidden className={cn("skeleton", className)} style={style} />;
}

export function SkeletonRows({ rows = 6, height = 44 }: { rows?: number; height?: number }) {
  return (
    <div role="status" aria-label="Loading" className="divide-y divide-line">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-4" style={{ height }}>
          <Skeleton className="h-3.5 w-6" />
          <Skeleton className="h-3.5" style={{ width: `${40 + ((i * 17) % 35)}%` }} />
          <Skeleton className="ml-auto h-3.5 w-16" />
        </div>
      ))}
    </div>
  );
}

/**
 * Left-aligned, on the content's left edge. Directly inside a Panel it takes the panel header's 16 px inset. `icon` is accepted for older callers and not drawn. */
export function EmptyState({
  title,
  children,
  action,
  className,
  titleAs: Title = "p",
}: {
  icon?: ReactNode;
  title: ReactNode;
  titleAs?: "p" | "h1" | "h2";
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
  compact?: boolean;
}) {
  return (
    <div className={cn("flex flex-col items-start py-4 text-left [.panel>&]:px-4", className)}>
      <Title className="text-[14px] font-semibold text-ink">{title}</Title>
      {children ? <div className="mt-0.5 max-w-[60ch] text-[13px] text-muted">{children}</div> : null}
      {action ? <div className="mt-3 flex flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}

export function ErrorState({ error, onRetry, title, className }: { error: unknown; onRetry?: () => void; title?: string; compact?: boolean; className?: string }) {
  const unreachable = error instanceof ApiError && error.unreachable;
  const msg = error instanceof Error ? error.message : "Something went wrong.";
  return (
    <div role="alert" className={cn("flex flex-col items-start py-4 text-left [.panel>&]:px-4", className)}>
      <p className="text-[14px] font-semibold text-bad">{title ?? (unreachable ? "Daybook’s data service isn’t answering" : "This didn’t load")}</p>
      <p className="mt-0.5 max-w-[60ch] text-[13px] text-muted">
        {unreachable ? "The page is fine; the API behind it is not reachable right now. It usually comes back within a minute." : msg}
      </p>
      {onRetry ? (
        <Button className="mt-3" onClick={onRetry}>
          <RefreshCw className="size-4" aria-hidden /> Try again
        </Button>
      ) : null}
    </div>
  );
}

export function Spinner({ className, label = "Loading" }: { className?: string; label?: string }) {
  return <LoaderCircle role="status" aria-label={label} className={cn("size-4 animate-spin text-muted", className)} />;
}

// ---------------------------------------------------------------------------------------------
// Tooltip
// ---------------------------------------------------------------------------------------------

export function Tip({ content, children, side = "top", align = "center" }: { content: ReactNode; children: ReactNode; side?: "top" | "bottom" | "left" | "right"; align?: "start" | "center" | "end" }) {
  // Settings → Hover explanations switches this and the shared `data-tip` layer together; off, the trigger is just its child.
  if (!usePrefs().hoverTips) return <>{children}</>;
  return (
    <RTooltip.Root>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal>
        <RTooltip.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={12}
          className="fade-in z-50 max-w-[320px] rounded-lg bg-ink px-3 py-2 text-[12px] leading-snug text-white shadow-[0_6px_20px_rgba(12,26,43,0.18)]"
        >
          {content}
          <RTooltip.Arrow className="fill-ink" />
        </RTooltip.Content>
      </RTooltip.Portal>
    </RTooltip.Root>
  );
}

// ---------------------------------------------------------------------------------------------
// Small facts
// ---------------------------------------------------------------------------------------------

/** `tip`: an explanation for the shared hover layer (HoverTips), shown instead of the plain title. */
/** `tip`: an explanation for the shared hover layer (HoverTips), such as where the rating comes from. */
export function RatingText({ rating, reviews, className, tip }: { rating?: number; reviews?: number; className?: string; tip?: string }) {
  if (rating == null) return <span className={cn("text-[12px] text-muted", className)}>No rating</span>;
  return (
    <span className={cn("text-[12px] text-ink-2 tnum", className)} data-tip={tip} aria-label={`Rated ${rating.toFixed(1)} out of 5${reviews ? ` from ${reviews} reviews` : ""}${tip ? `. ${tip}` : ""}`}>
      <span className="font-semibold text-ink">{rating.toFixed(1)}</span>/5
      {reviews ? <span className="ml-1.5 text-muted">{reviews.toLocaleString("en-US")}&nbsp;reviews</span> : null}
    </span>
  );
}

/** `tip`: an explanation for the shared hover layer (HoverTips). `title` stays for pages outside the app shell (the day sheet). */
export function ExternalLink({ href, children, className, title, tip }: { href: string; children: ReactNode; className?: string; title?: string; tip?: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cn("link inline-flex items-center gap-0.5", className)} title={title} data-tip={tip} aria-description={tip}>
      {children}
      <ArrowUpRight className="size-3 shrink-0" aria-hidden />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

export function LinkedInGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn("size-3.5", className)} fill="currentColor">
      <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286ZM5.337 7.433a2.062 2.062 0 1 1 0-4.125 2.062 2.062 0 0 1 0 4.125Zm1.782 13.019H3.555V9h3.564v11.452ZM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003Z" />
    </svg>
  );
}

/** The <option>s of a select, the ones with a `group` under an <optgroup> of that name (in the order the groups first appear). */
export function GroupedOptions({ options }: { options: { value: string; label: string; group?: string }[] }) {
  const groups = [...new Set(options.flatMap((o) => (o.group ? [o.group] : [])))];
  return (
    <>
      {options
        .filter((o) => !o.group)
        .map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      {groups.map((g) => (
        <optgroup key={g} label={g}>
          {options
            .filter((o) => o.group === g)
            .map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
        </optgroup>
      ))}
    </>
  );
}

/**
 * Segmented control (radio group semantics). One tab stop, the selected option (roving tabindex, as SegmentTabs on
 * Leads): the arrow keys move the selection and focus, Home and End go to the ends.
 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "md",
}: {
  value: T;
  options: { value: T; label: ReactNode; count?: number }[];
  onChange: (v: T) => void;
  label: string;
  size?: Size;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // With no option selected, the first one is the tab stop.
  const active = Math.max(0, options.findIndex((o) => o.value === value));
  const onKeyDown = (e: KeyboardEvent) => {
    const n = options.length;
    if (!n) return;
    let i: number;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") i = (active + 1) % n;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") i = (active - 1 + n) % n;
    else if (e.key === "Home") i = 0;
    else if (e.key === "End") i = n - 1;
    else return;
    e.preventDefault();
    if (options[i].value !== value) onChange(options[i].value);
    refs.current[i]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg border border-line-strong bg-paper p-0.5" onKeyDown={onKeyDown}>
      {options.map((o, i) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={i === active ? 0 : -1}
            onClick={() => onChange(o.value)}
            className={cn(
              "inline-flex items-center gap-2 rounded-md px-3 font-medium transition-colors",
              size === "sm" ? "h-7 text-[12px]" : "h-8 text-[13px]",
              on ? "bg-surface text-ink shadow-[0_0_0_1px_var(--color-line-strong)]" : "text-muted hover:text-ink",
            )}
          >
            {o.label}
            {o.count != null ? <span className="text-[11px] text-muted tnum">{o.count}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export function StatLine({ label, value, hint }: { label: ReactNode; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5">
      <dt className="text-[13px] text-muted">{label}</dt>
      <dd className="text-right text-[13px] text-ink tnum">
        {value}
        {hint ? <span className="ml-1 text-muted">{hint}</span> : null}
      </dd>
    </div>
  );
}
