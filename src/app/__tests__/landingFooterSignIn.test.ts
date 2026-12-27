// @vitest-environment jsdom
// Row 110: the landing footer carried a second sign-in door to a reader who is already signed in. Guests keep the
// owner-supplied footer exactly; a signed-in reader must not see the footer link. The header control is deliberate
// (owner, 18 Dec: "Sign in" for both readers, and /login hands a signed-in reader on) and is not part of this row.
// The page cannot be rendered in jsdom (canvas/WebGL globe), so this is a contract test over the page source:
// reverted to an unguarded anchor, or rendered for everyone, it fails.
import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

const page = readFileSync("src/app/page.tsx", "utf8");

describe("landing footer sign-in door (row 110)", () => {
  it("renders the footer's Member Sign In link only for a reader who is not signed in", () => {
    expect(page).toContain('{signedIn !== true && <a href="/login">Member Sign In</a>}');
  });

  it("has exactly one Member Sign In anchor, and it is inside the signed-in guard", () => {
    expect(page.split("Member Sign In").length - 1).toBe(1);
    const at = page.indexOf("Member Sign In");
    const before = page.slice(Math.max(0, at - 80), at);
    expect(before).toContain("signedIn !== true &&");
  });
});
