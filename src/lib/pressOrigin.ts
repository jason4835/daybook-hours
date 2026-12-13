/**
 * Where the last press landed, as --press-x / --press-y on the page. Anything that opens from a press (dialogs, in
 * styles.css) grows from that point instead of from nowhere. A keyboard press on a button or link counts as a press on
 * its centre; any other key (a shortcut) clears the point, so what it opens grows from the middle as before.
 */
export function trackPressOrigin(root: HTMLElement = document.documentElement) {
  const set = (x: number, y: number) => {
    root.style.setProperty("--press-x", `${Math.round(x)}px`);
    root.style.setProperty("--press-y", `${Math.round(y)}px`);
  };
  const clear = () => {
    root.style.removeProperty("--press-x");
    root.style.removeProperty("--press-y");
  };
  document.addEventListener("pointerdown", (e) => set(e.clientX, e.clientY), true);
  document.addEventListener(
    "keydown",
    (e) => {
      const el = e.target instanceof Element ? e.target.closest("button, a, summary, [role=button], [role=menuitem]") : null;
      if ((e.key === "Enter" || e.key === " ") && el) {
        const r = el.getBoundingClientRect();
        set(r.left + r.width / 2, r.top + r.height / 2);
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.length === 1) clear();
    },
    true,
  );
}
