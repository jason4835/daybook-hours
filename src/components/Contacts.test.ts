import { describe, expect, it } from "vitest";
import { emailBadge } from "./Contacts";

describe("emailBadge", () => {
  it("says email lookup is not set up when no finder is configured, rather than that none was found", () => {
    expect(emailBadge({ emailStatus: "none" }, false, true)).toMatchObject({ label: "No email", hint: "Email lookup is not set up on this site." });
  });

  it("keeps the usual wording when a finder is configured", () => {
    expect(emailBadge({ emailStatus: "none" }, false, false).hint).toBe("No business email found.");
  });

  it("never changes a found address, and tells a guest addresses are hidden", () => {
    expect(emailBadge({ email: "pat@hotel.example", emailStatus: "published" }, false, true).label).toBe("Published");
    expect(emailBadge({ emailStatus: "none" }, true, true).label).toBe("Email shown after sign-in");
  });
});
