import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GOOGLE_KEY, slimPage } from "../../scripts/markets";
import { FIXTURES_DIR, fixture, hasFixture } from "../fixture-files.test-helper";
const HAS_PAGES = hasFixture("markets");

describe("slimPage", () => {
  it("keeps a JSON site's data script only, cut to the object its parser reads", () => {
    const html =
      '<html><head><script src="a.js"></script></head><body><div class="card">x</div>' +
      '<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"messages":{"a":1},' +
      '"prefetchedHotels":{"hotels":[{"name":"A\\u003cb"}]}}},"buildId":"z"}</script></body></html>';
    expect(slimPage("dayuse", html)).toBe(
      '<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"prefetchedHotels":{"hotels":[{"name":"A\\u003cb"}]}}}}</script>\n',
    );
    expect(slimPage("daybreak", '<script type="application/json" id="dbh-app-state">{"language":{},"hotels":{"a":1}}</script>')).toBe(
      '<script type="application/json" id="dbh-app-state">{"hotels":{"a":1}}</script>\n',
    );
  });

  it("cuts scripts, styles, SVG drawings and inline styles from markup, and keeps comments and attributes", () => {
    const html =
      '<head><meta charset="utf-8"><link rel="stylesheet" href="a.css"><style>.a{}</style><script>var s="</div>";</script></head>' +
      '<div class="s-hotel" data-hotel-item style="color:red"><svg class="star-solid" viewBox="0 0 1 1"><path d="M0 0"/></svg>' +
      "<span>(<!-- -->38<!-- -->)</span><noscript><img src=x></noscript></div>";
    expect(slimPage("hotelsbyday", html)).toBe(
      '<head></head><div class="s-hotel" data-hotel-item><svg class="star-solid" viewBox="0 0 1 1"></svg><span>(<!-- -->38<!-- -->)</span></div>',
    );
  });

  it("falls back to the markup cut when a JSON site's script is not the expected shape", () => {
    expect(slimPage("dayuse", '<p>a</p><script id="__NEXT_DATA__">not json</script>')).toBe("<p>a</p>");
  });

  it.skipIf(!HAS_PAGES)("the saved pages stay under 1 MB in all and hold no Google API keys", () => {
    const files = readdirSync(`${FIXTURES_DIR}markets`).map((f) => fixture(`markets/${f}`));
    expect(files.reduce((n, t) => n + Buffer.byteLength(t), 0)).toBeLessThan(1_000_000);
    for (const t of files) expect(t).not.toMatch(new RegExp(GOOGLE_KEY.source));
  });
});
