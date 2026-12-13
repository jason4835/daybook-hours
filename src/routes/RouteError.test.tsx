import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PublicSheetErrorView } from "./RouteError";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("the public day sheet's error page", () => {
  it("speaks to the hotel, not to a Daybook user", () => {
    for (const staleChunk of [false, true]) {
      const t = text(renderToStaticMarkup(<PublicSheetErrorView staleChunk={staleChunk} />));
      expect(t).toContain("This page didn’t load.");
      expect(t).toContain("Reload");
      expect(t).not.toMatch(/Today|drafts|approvals|Daybook|screen/);
    }
    expect(renderToStaticMarkup(<PublicSheetErrorView staleChunk={false} />)).not.toContain("href=");
  });

  it("is the error element of /d/:token, while the app keeps its own", () => {
    const src = readFileSync(fileURLToPath(new URL("../router.tsx", import.meta.url)), "utf8");
    const publicRoute = src.slice(src.indexOf('path: "/d/:token"'), src.indexOf('path: "/",'));
    expect(publicRoute).toContain("errorElement: <PublicSheetError />");
    expect(publicRoute).not.toContain("<RouteError />");
  });
});
