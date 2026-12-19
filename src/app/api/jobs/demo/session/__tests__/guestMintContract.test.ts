/**
 * The guest mint is the one place the demo's openness is decided, and the read route trusts the token it is handed.
 * Nothing else in the guest path narrows what a session may show, so this test reads the mint itself: a guest session
 * must carry the guest's own card count as openCards - three, since 19 Dec 2026, when the owner asked for the three
 * demo cards to be shown fully open. A zero there is the old behaviour and it is what this test now forbids.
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
  // Owner, 19 Dec 2026, 12:11: "sab dikhaoo 3 cards sab dikhaoo demo ke time ... udhar b dikhaoo sara open logo bagera
  // ke sath" - the three demo cards are fully open, so the guest mint no longer closes them. The count is the guest's
  // own (three), not the feed's five: those are two surfaces and he set the feed's number deliberately.
  it("mints the guest session with every one of its three cards open", () => {
    const guest = SOURCE.slice(SOURCE.indexOf("guest: true,") - 900, SOURCE.indexOf("guest: true,") + 900);
    expect(guest).toMatch(/openCards:\s*DEMO_GUEST_MAX_IDS,/);
    expect(guest).not.toMatch(/openCards:\s*0,/);
    expect(guest).not.toMatch(/openCards:\s*OPEN_ROWS_PER_CATEGORY/);
  });

  it("leaves the signed-in mint's own window alone", () => {
    expect(SOURCE).toMatch(/openCards: tourLive \? Math\.min\(DEMO_OPEN_CARD_COUNT, picked\.ids\.length\) : 1,/);
  });
});
