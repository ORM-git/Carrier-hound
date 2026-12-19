/**
 * The guest mint is the one place the demo's openness is decided, and the read route trusts the token it is handed.
 * Nothing else in the guest path narrows what a session may show, so this test reads the mint itself: a guest session
 * must carry openCards 0, or the three rows it names come back fully open and the demo is the feed again.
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
  it("mints the guest session with no open cards", () => {
    const guest = SOURCE.slice(SOURCE.indexOf("guest: true,") - 600, SOURCE.indexOf("guest: true,") + 400);
    expect(guest).toMatch(/openCards:\s*0,/);
  });

  it("leaves the signed-in mint's own window alone", () => {
    expect(SOURCE).toMatch(/openCards: tourLive \? Math\.min\(DEMO_OPEN_CARD_COUNT, picked\.ids\.length\) : 1,/);
  });
});
