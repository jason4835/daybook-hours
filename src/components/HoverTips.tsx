/**
 * One hover tooltip for the whole app, for elements that carry their explanation as plain text in `data-tip`. Lists
 * of lead rows use it instead of a Radix tooltip per element: one set of listeners on the document, one floating box.
 *
 * - Mouse and pen only: a tap never shows it (a tap opens the lead).
 * - Keyboard focus shows it at once and blur hides it. Focus from a click does not (`:focus-visible` only).
 * - Shows after 350 ms, or at once when moving from one explained element to the next.
 * - Hides on leave, scroll, any key (Escape included), a press, resize and window blur. After a press it stays hidden
 *   until the pointer leaves that element.
 * - Text only: the attribute is set as a text node, never as HTML. A line break in it starts a new line.
 * - Hidden from screen readers: every explained element carries the same facts in its own label.
 * - Off when Settings turns hover explanations off: the layer then has no listeners and shows nothing.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { placeTip, TIP_ARROW_H, TIP_ARROW_W } from "@/lib/tipPlacement";
import { cn } from "@/lib/format";
import { usePrefs } from "@/lib/prefs";

export const TIP_DELAY_MS = 350;
/** After a tooltip hides, the next one within this time shows at once (as Radix's skipDelayDuration). */
const SKIP_MS = 300;

interface Shown {
  el: Element;
  text: string;
  animate: boolean;
}

function tipTarget(node: EventTarget | null): Element | null {
  if (!(node instanceof Element)) return null;
  const el = node.closest("[data-tip]");
  return el && el.getAttribute("data-tip") ? el : null;
}

/** The explained element keyboard focus landed in, if any. A click's focus does not match `:focus-visible`. */
export function focusTipTarget(node: EventTarget | null): Element | null {
  return node instanceof Element && node.matches(":focus-visible") ? tipTarget(node) : null;
}

export function HoverTipLayer() {
  return usePrefs().hoverTips ? <ActiveHoverTipLayer /> : null;
}

function ActiveHoverTipLayer() {
  const [shown, setShown] = useState<Shown | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const arrowRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: Element | null = null;
    let current: Element | null = null;
    let suppressed: Element | null = null;
    let hiddenAt = 0;

    const show = (el: Element, animate: boolean) => {
      pending = null;
      current = el;
      setShown({ el, text: el.getAttribute("data-tip") ?? "", animate });
    };
    const hide = () => {
      clearTimeout(timer);
      pending = null;
      if (current) hiddenAt = performance.now();
      current = null;
      setShown(null);
    };

    const onOver = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" && e.pointerType !== "pen") return;
      const el = tipTarget(e.target);
      if (suppressed && el !== suppressed) suppressed = null;
      if (el === current || el === pending) return;
      if (!el || el === suppressed) {
        if (current || pending) hide();
        return;
      }
      clearTimeout(timer);
      if (current || performance.now() - hiddenAt < SKIP_MS) {
        show(el, false);
      } else {
        pending = el;
        timer = setTimeout(() => show(el, true), TIP_DELAY_MS);
      }
    };
    // Leaving the window: no pointerover follows.
    const onOut = (e: PointerEvent) => {
      if (!e.relatedTarget && (current || pending)) hide();
    };
    const onDown = (e: PointerEvent) => {
      suppressed = tipTarget(e.target);
      if (current || pending) hide();
    };
    const onAny = () => {
      if (current || pending) hide();
    };
    // Runs after the capture keydown above has hidden the previous tip, so Tab and arrow keys move it along.
    const onFocus = (e: FocusEvent) => {
      const el = focusTipTarget(e.target);
      if (!el || el === current || el === suppressed) return;
      clearTimeout(timer);
      show(el, true);
    };
    const onBlur = (e: FocusEvent) => {
      if (current && current === tipTarget(e.target)) hide();
    };

    document.addEventListener("pointerover", onOver, { passive: true });
    document.addEventListener("pointerout", onOut, { passive: true });
    document.addEventListener("pointerdown", onDown, { capture: true, passive: true });
    document.addEventListener("keydown", onAny, true);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onBlur);
    window.addEventListener("scroll", onAny, { capture: true, passive: true });
    window.addEventListener("resize", onAny, { passive: true });
    window.addEventListener("blur", onAny);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("pointerout", onOut);
      document.removeEventListener("pointerdown", onDown, { capture: true });
      document.removeEventListener("keydown", onAny, true);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", onBlur);
      window.removeEventListener("scroll", onAny, { capture: true });
      window.removeEventListener("resize", onAny);
      window.removeEventListener("blur", onAny);
    };
  }, []);

  // Measure, then place beside the element before the browser paints.
  useLayoutEffect(() => {
    const box = boxRef.current;
    const arrow = arrowRef.current;
    if (!shown || !box || !arrow) return;
    if (!shown.el.isConnected) {
      setShown(null);
      return;
    }
    // Measure at the origin: a box left near the right edge by the previous tip would wrap narrower.
    box.style.left = "0px";
    box.style.top = "0px";
    const r = shown.el.getBoundingClientRect();
    const p = placeTip(
      { left: r.left, top: r.top, width: r.width, height: r.height },
      { width: box.offsetWidth, height: box.offsetHeight },
      { width: document.documentElement.clientWidth, height: window.innerHeight },
    );
    box.style.left = `${p.left}px`;
    box.style.top = `${p.top}px`;
    box.style.visibility = "visible";
    arrow.style.left = `${p.arrowLeft}px`;
    arrow.style.top = p.side === "top" ? "100%" : `-${TIP_ARROW_H}px`;
    arrow.style.transform = p.side === "top" ? "" : "rotate(180deg)";
  }, [shown]);

  if (!shown || typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={boxRef}
      aria-hidden
      // Same look as `Tip` in ui.tsx. The fade is the shared .fade-in, which prefers-reduced-motion turns off (styles.css).
      className={cn(
        "pointer-events-none fixed z-50 max-w-[320px] rounded-lg bg-ink px-3 py-2 text-[12px] leading-snug whitespace-pre-line text-white shadow-[0_6px_20px_rgba(12,26,43,0.18)]",
        shown.animate && "fade-in",
      )}
      style={{ left: 0, top: 0, visibility: "hidden" }}
    >
      {shown.text}
      <svg ref={arrowRef} width={TIP_ARROW_W} height={TIP_ARROW_H} viewBox="0 0 30 10" preserveAspectRatio="none" className="absolute fill-ink">
        <polygon points="0,0 30,0 15,10" />
      </svg>
    </div>,
    document.body,
  );
}
