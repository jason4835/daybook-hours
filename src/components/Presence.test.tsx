import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PLATFORMS } from "@shared/constants";
import type { NapprStatus, PlatformId } from "@shared/types";
import { contrast } from "@/lib/contrast";
import { napprStatusText } from "@/lib/platform";
import { NapprStatusBadge, PresenceDots } from "./Presence";

const render = (status: NapprStatus, via?: PlatformId, size: "sm" | "md" = "md") =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <NapprStatusBadge status={status} via={via} size={size} />
    </QueryClientProvider>,
  );
const badge = (via?: PlatformId, size: "sm" | "md" = "md") => render("via_aggregator", via, size);

describe("Nappr chip wording", () => {
  it("stays generic when the API does not name the aggregator", () => {
    expect(napprStatusText("via_aggregator")).toBe("On Nappr via an aggregator");
    const h = badge();
    expect(h).toContain("via an aggregator");
    expect(h).toContain('aria-label="On Nappr via an aggregator"');
    for (const p of Object.values(PLATFORMS)) if (p.id !== "nappr") expect(h).not.toContain(p.label);
  });

  it.each((Object.keys(PLATFORMS) as PlatformId[]).filter((p) => p !== "nappr" && p !== "direct"))("names the platform only when napprVia is present (%s)", (via) => {
    const label = PLATFORMS[via].label;
    expect(napprStatusText("via_aggregator", via)).toBe(`On Nappr via ${label}`);
    expect(badge(via)).toContain(`via ${label}`);
    expect(badge(via, "sm")).toContain(label);
  });

  it("keeps the other two states", () => {
    expect(napprStatusText("direct")).toBe("On Nappr direct");
    expect(napprStatusText("not_on_nappr")).toBe("Not on Nappr");
  });

  it("never fades the chip's small text: faded, it failed WCAG AA contrast on the sky wash", () => {
    expect(badge()).not.toMatch(/opacity-/);
  });
});

describe("Nappr chip contrast", () => {
  const css = readFileSync(fileURLToPath(new URL("../styles.css", import.meta.url)), "utf8");
  // Tailwind's built-in white is not a theme token; every other colour comes from styles.css.
  const token = (name: string) => (name === "white" ? "#ffffff" : new RegExp(`--color-${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(css)?.[1]);
  const colours = (html: string) => {
    const cls = /class="([^"]*)"/.exec(html)![1].split(/\s+/);
    // Named colour utilities only: skips sizes such as text-[13px].
    const pick = (prefix: string) => cls.map((c) => new RegExp(`^${prefix}-([a-z][a-z-]*)$`).exec(c)?.[1]).find(Boolean)!;
    return { fg: token(pick("text")), bg: token(pick("bg")) };
  };

  it.each(["via_aggregator", "direct"] as const)("%s chip text reaches 4.5:1 on its background", (status) => {
    const { fg, bg } = colours(render(status, "byhours"));
    expect(fg).toMatch(/^#[0-9a-f]{6}$/i);
    expect(bg).toMatch(/^#[0-9a-f]{6}$/i);
    expect(contrast(fg!, bg!)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("PresenceDots display (#23)", () => {
  const classes = (className?: string) => /class="([^"]*)"/.exec(renderToStaticMarkup(<PresenceDots platforms={["dayuse"]} className={className} />))![1].split(/\s+/);

  it("lets the caller's display classes replace the default inline-flex", () => {
    const cls = classes("hidden sm:inline-flex");
    expect(cls).toContain("hidden");
    expect(cls).toContain("sm:inline-flex");
    expect(cls).not.toContain("inline-flex");
  });

  it("defaults to inline-flex", () => {
    expect(classes()).toContain("inline-flex");
  });
});
