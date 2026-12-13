/**
 * useHourBrush against a stubbed router: what it reads from the URL and what its setters write back.
 * (Tests run in Node without a DOM, so the router's search params are replaced with a spy.)
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

let current = new URLSearchParams();
const setParams = vi.fn();

vi.mock("react-router-dom", () => ({
  useSearchParams: () => [current, setParams],
}));

const { useHourBrush } = await import("./brush");
type Brush = ReturnType<typeof useHourBrush>;

function capture(): Brush {
  let out: Brush | undefined;
  function Probe() {
    out = useHourBrush();
    return null;
  }
  renderToStaticMarkup(<Probe />);
  return out!;
}

/** Applies what the hook handed to setSearchParams to the current params. */
function written(): URLSearchParams {
  const [arg, opts] = setParams.mock.calls.at(-1)!;
  expect(opts).toMatchObject({ replace: true });
  return typeof arg === "function" ? arg(current) : arg;
}

describe("useHourBrush", () => {
  beforeEach(() => {
    setParams.mockReset();
  });

  it("reads the range from the URL", () => {
    current = new URLSearchParams("hours=18-22&tab=map");
    expect(capture().range).toEqual({ fromHour: 18, toHour: 22 });
    current = new URLSearchParams("tab=map");
    expect(capture().range).toBeNull();
  });

  it("set writes ?hours= and preserves other parameters", () => {
    current = new URLSearchParams("tab=prices&flag=nappr_higher");
    capture().set({ fromHour: 6, toHour: 9 });
    const next = written();
    expect(next.get("hours")).toBe("6-9");
    expect(next.get("tab")).toBe("prices");
    expect(next.get("flag")).toBe("nappr_higher");
  });

  it("clear removes the brush and nothing else", () => {
    current = new URLSearchParams("hours=18-22&zone=penn");
    capture().clear();
    expect(written().toString()).toBe("zone=penn");
  });
});
