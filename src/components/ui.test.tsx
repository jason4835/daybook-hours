import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Segmented } from "./ui";

const options = [
  { value: "a", label: "A" },
  { value: "b", label: "B" },
  { value: "c", label: "C" },
] as const;

describe("Segmented", () => {
  it("is a radio group with one tab stop, the selected option", () => {
    const h = renderToStaticMarkup(<Segmented value="b" options={[...options]} onChange={() => {}} label="View" />);
    expect(h).toContain('role="radiogroup"');
    const radios = [...h.matchAll(/<button[^>]*role="radio"[^>]*>/g)].map((m) => m[0]);
    expect(radios).toHaveLength(3);
    expect(radios.map((r) => /tabindex="0"/.test(r))).toEqual([false, true, false]);
    expect(radios.filter((r) => /tabindex="-1"/.test(r))).toHaveLength(2);
    expect(radios[1]).toContain('aria-checked="true"');
  });

  it("makes the first option the tab stop when none is selected", () => {
    const h = renderToStaticMarkup(<Segmented value={"x" as "a"} options={[...options]} onChange={() => {}} label="View" />);
    const radios = [...h.matchAll(/<button[^>]*role="radio"[^>]*>/g)].map((m) => m[0]);
    expect(radios.map((r) => /tabindex="0"/.test(r))).toEqual([true, false, false]);
  });
});
