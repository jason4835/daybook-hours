import { describe, expect, it } from "vitest";
import { slotFlagSentence } from "./Slots";

describe("hours flags", () => {
  it("say a hotel's flags as one sentence, in a fixed order", () => {
    expect(slotFlagSentence(["competitor_longer", "competitor_earlier", "competitor_later"])).toBe("A competitor opens earlier, closes later and sells longer stays");
    expect(slotFlagSentence(["competitor_later", "competitor_earlier"])).toBe("A competitor opens earlier and closes later");
    expect(slotFlagSentence(["competitor_longer"])).toBe("A competitor sells longer stays");
    expect(slotFlagSentence([])).toBe("");
  });
});
