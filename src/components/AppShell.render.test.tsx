import { renderToStaticMarkup } from "react-dom/server";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { AppShell } from "./AppShell";

function render(path: string): string {
  const router = createMemoryRouter(
    [{ path: "/", element: <AppShell />, children: [{ index: true, element: <p /> }, { path: "*", element: <p /> }] }],
    { initialEntries: [path] },
  );
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("the app shell", () => {
  it("keeps Settings beside About in the phone header", () => {
    const html = render("/");
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    expect(header).toMatch(/<a[^>]*aria-label="Settings"[^>]*href="\/settings"|<a[^>]*href="\/settings"[^>]*aria-label="Settings"/);
    expect(header).toMatch(/aria-label="About"/);
    expect(header.indexOf('aria-label="Settings"')).toBeLessThan(header.indexOf('aria-label="About"'));
  });

  it("marks the current screen with a wash, not a stripe down its edge", () => {
    const html = render("/settings");
    const active = html.match(/<a[^>]*aria-current="page"[^>]*>/g) ?? [];
    expect(active.some((a) => a.includes("bg-sky-wash"))).toBe(true);
    expect(html).not.toContain("w-[3px]");
  });
});
