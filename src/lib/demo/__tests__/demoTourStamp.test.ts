// @vitest-environment jsdom
/**
 * Owner, 30 Dec 2026: "account delete karne ke baad firse agar auu to mujhe follow up demo dikhana chyiye after select
 * catagory .. if it deleted still also".
 *
 * The demo's "tour taken" stamp lives in the browser and outlives the account, so a reader who deleted an account and
 * signed up again carried it into the new account and their category pick landed on the feed with the cards open and no
 * five steps. The fix is one call at signup: forget the stamp. These cells hold the two things that can go wrong with
 * it - clearing something else, and clearing nothing because the key moved.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { DEMO_TOUR_DONE_KEY, forgetDemoTourTaken } from "@/lib/demo/demoFunnel";

describe("the demo's tour stamp", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("is the key the jobs page reads, under one name", () => {
    // The jobs page's GUEST_DEMO_DONE_KEY is this constant. If either literal moves, the clear stops working and
    // nothing else notices: the tour would simply keep being suppressed for a returning reader.
    expect(DEMO_TOUR_DONE_KEY).toBe("cm.demo.tourDone.v1");
  });

  it("is cleared by a fresh signup, so the next reader in this browser is not told the tour is behind them", () => {
    window.localStorage.setItem(DEMO_TOUR_DONE_KEY, "1");
    forgetDemoTourTaken();
    expect(window.localStorage.getItem(DEMO_TOUR_DONE_KEY)).toBeNull();
  });

  it("leaves every other mark in this browser alone", () => {
    window.localStorage.setItem(DEMO_TOUR_DONE_KEY, "1");
    window.localStorage.setItem("cm.demo.tourDismissed.v1", "1");
    window.localStorage.setItem("cm.demo.seen.v1", "1");
    forgetDemoTourTaken();
    expect(window.localStorage.getItem("cm.demo.tourDismissed.v1")).toBe("1");
    expect(window.localStorage.getItem("cm.demo.seen.v1")).toBe("1");
  });

  it("is harmless when there is no stamp to clear", () => {
    expect(() => forgetDemoTourTaken()).not.toThrow();
    expect(window.localStorage.getItem(DEMO_TOUR_DONE_KEY)).toBeNull();
  });
});
