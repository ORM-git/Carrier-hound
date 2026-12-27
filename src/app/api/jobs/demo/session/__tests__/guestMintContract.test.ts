/**
 * The guest mint is the one place the demo's openness is decided, and the read route trusts the token it is handed.
 * Nothing else in the guest path narrows what a session may show, so this test reads the mint itself: a guest session
 * must carry the three-open boundary, capped at the ids it names. Without the boundary every card on the page comes
 * back masked, which is the tour with nothing to show; without the cap, a category whose sample holds fewer rows than
 * the boundary refuses to mint at all.
 *
 * A source contract rather than a route test: the route needs a Supabase read, an auth check and an HMAC fixture to
 * reach the same line, and every one of those is stubbed away by the time the token is minted. Reading the mint is the
 * assertion that actually fails when the number is dropped.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SOURCE = readFileSync(join(process.cwd(), "src/app/api/jobs/demo/session/route.ts"), "utf8");

describe("the guest demo mint", () => {
  it("mints the guest session with the first three cards open", () => {
    // The guest mint's whole call, from the mint down to its closing brace: the window has to reach past the comments
    // between `guest: true` and the boundary, which is where the last of them sits.
    const guestMint = SOURCE.indexOf("guest: true,");
    const guest = SOURCE.slice(guestMint - 600, SOURCE.indexOf("});", guestMint) + 3);
    // The boundary is a named constant rather than a literal, so the rule (three open, the rest masked) is stated
    // once. Its value is pinned in src/lib/demo/__tests__/demoSession.test.ts.
    expect(guest).toMatch(/openCards:\s*Math\.min\(DEMO_GUEST_OPEN_IDS,\s*ids\.length\)/);
    expect(guest).not.toMatch(/openCards:\s*0,/);
  });

  it("leaves the signed-in mint's own window alone", () => {
    expect(SOURCE).toMatch(/openCards: tourLive \? Math\.min\(DEMO_OPEN_CARD_COUNT, picked\.ids\.length\) : 1,/);
  });
});
