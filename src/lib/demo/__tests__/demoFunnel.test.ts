import { describe, expect, it } from "vitest";
import {
  DEMO_FLAGS_OFF,
  DEMO_REQUIRE_RESUME_VALUE,
  DEMO_STEP_COUNT,
  demoCategoryHref,
  demoExitHref,
  demoFlagsFor,
  demoEntryHref,
  demoOnboardingHref,
  demoPricingHref,
  demoRetiredTarget,
  demoReturnHref,
  demoSignupHref,
  isDemoEntryTarget,
  isDemoLastStep,
  isDemoOnboardingTarget,
  isDemoOriginTarget,
  parseDemoQuery,
  requiresResumeOnboarding,
} from "../demoFunnel";
import { getValidReturnUrl } from "@/lib/auth/returnTo";
import { safeInternalPath } from "@/lib/billing/returnTo";

describe("the demo phase the URL asks for", () => {
  it("opens on the category chooser, with nothing chosen yet", () => {
    // Owner, 16 Dec 2026: "view job then select catagory then demo" - the chooser is back, so a bare entry is the
    // choice, not the tour. It reverses his 15 Dec "View jobs ke baad catagory mat dikhaoo".
    expect(parseDemoQuery("")).toEqual({ category: "", phase: "category" });
    expect(parseDemoQuery("?phase=category")).toEqual({ category: "", phase: "category" });
    expect(parseDemoQuery("?phase=banana")).toEqual({ category: "", phase: "category" });
  });

  it("keeps the post-pricing return out of the chooser", () => {
    // A reader coming back from payment already chose; asking again would lose the one open card the return state is.
    expect(parseDemoQuery("?phase=post_pricing")).toEqual({ category: "", phase: "post_pricing" });
    expect(parseDemoQuery("?category=engineering&phase=post_pricing")).toEqual({
      category: "engineering",
      phase: "post_pricing",
    });
  });

  it("runs the tour once a category is chosen", () => {
    expect(parseDemoQuery("?category=engineering")).toEqual({ category: "engineering", phase: "tour" });
    // A stale or unknown phase on a chosen category is the tour, not a third state.
    expect(parseDemoQuery("?category=engineering&phase=tour")).toEqual({ category: "engineering", phase: "tour" });
    expect(parseDemoQuery("?category=engineering&phase=banana")).toEqual({ category: "engineering", phase: "tour" });
  });

  it("reads the pricing return as the one-open state", () => {
    expect(parseDemoQuery("?category=engineering&phase=post_pricing")).toEqual({
      category: "engineering",
      phase: "post_pricing",
    });
  });

  it("accepts the query with or without its leading question mark", () => {
    expect(parseDemoQuery("category=data")).toEqual(parseDemoQuery("?category=data"));
  });
});

describe("the URLs the funnel walks survive the real validators", () => {
  it("keeps the chosen category on the category URL", () => {
    expect(demoCategoryHref("engineering")).toBe("/demo?category=engineering");
    expect(demoCategoryHref("")).toBe("/demo");
    expect(demoCategoryHref("  data science  ")).toBe("/demo?category=data%20science");
  });

  it("carries the category into the pricing return state", () => {
    expect(demoReturnHref("engineering")).toBe("/demo?category=engineering&phase=post_pricing");
    expect(parseDemoQuery(new URL(demoReturnHref("engineering"), "https://x.test").search)).toEqual({
      category: "engineering",
      phase: "post_pricing",
    });
  });

  it("survives return validation from pricing", () => {
    const pricing = demoPricingHref("engineering");
    const next = new URL(pricing, "https://x.test").searchParams.get("next");
    // The pricing page refuses anything that is not a same-site path.
    expect(safeInternalPath(next)).toBe("/demo?category=engineering&phase=post_pricing");
  });

  it("walks the owner's order end to end: sign up, onboarding with the resume, then pricing, then the masked feed", () => {
    // Owner, 14 Dec: "sign up and then onboarding then resume uploading then direct pricing page".
    const signup = demoSignupHref("engineering");
    const signupUrl = new URL(signup, "https://x.test");
    expect(signupUrl.pathname).toBe("/signup");

    // hop 1: sign-up hands the reader to onboarding, which requires the resume
    const onboarding = getValidReturnUrl(signupUrl.searchParams.get("next"), "/jobs");
    const onboardingUrl = new URL(onboarding, "https://x.test");
    expect(onboardingUrl.pathname).toBe("/onboarding");
    expect(onboardingUrl.searchParams.get("requireResume")).toBe(DEMO_REQUIRE_RESUME_VALUE);
    expect(isDemoOnboardingTarget(onboarding)).toBe(true);

    // hop 2: onboarding's Finish hands them to the demo's own pricing visit
    const pricing = getValidReturnUrl(onboardingUrl.searchParams.get("next"), "/jobs");
    expect(pricing).toBe(demoPricingHref("engineering"));
    expect(isDemoOriginTarget(pricing)).toBe(true);

    // hop 3: pricing's "not now" path lands back on the one-open masked feed
    const back = safeInternalPath(new URL(pricing, "https://x.test").searchParams.get("next"));
    expect(back).toBe("/demo?category=engineering&phase=post_pricing");
    // Narrowed for tsc: safeInternalPath answers string | null, and a null here means the demo's return hop lost its
    // `next`, which the assertion above already fails on. Throwing keeps the line below from compiling against null.
    if (back === null) throw new Error("the demo return hop lost its next");
    expect(parseDemoQuery(new URL(back, "https://x.test").search).phase).toBe("post_pricing");
  });

  it("does not treat an ordinary onboarding arrival as the demo's", () => {
    expect(isDemoOnboardingTarget("/onboarding?next=%2Fjobs")).toBe(false);
    expect(isDemoOnboardingTarget("/onboarding")).toBe(false);
    expect(isDemoOnboardingTarget("/jobs")).toBe(false);
    expect(isDemoOnboardingTarget(null)).toBe(false);
  });

  it("survives the onboarding hand-off with the resume requirement intact", () => {
    const onboarding = demoOnboardingHref("/jobs");
    const url = new URL(onboarding, "https://x.test");
    expect(url.pathname).toBe("/onboarding");
    expect(url.searchParams.get("requireResume")).toBe(DEMO_REQUIRE_RESUME_VALUE);
    expect(url.searchParams.get("next")).toBe("/jobs");
    // Onboarding validates its own return target before using it.
    expect(getValidReturnUrl(url.searchParams.get("next"), "/jobs")).toBe("/jobs");
  });
});

describe("step five's exit", () => {
  it("sends a guest to sign-up and lands them on the category chooser", () => {
    // Owner, 18 Dec: "fir sign up khatam hoga to jobs me redirect kardena" - the tour ends at sign-up, and sign-up
    // ends at the feed. Payment is the separate branch, so it is not in this URL at all.
    const href = demoExitHref({ category: "engineering", signedIn: false });
    expect(href).toBe(`/signup?next=${encodeURIComponent(demoEntryHref())}`);
    const url = new URL(href, "https://x.test");
    expect(url.pathname).toBe("/signup");
    // The destination the sign-up hands back is what the gate reads, so the marker has to survive that round trip.
    expect(url.searchParams.get("next")).toBe("/demo?demo=1");
    expect(isDemoEntryTarget(url.searchParams.get("next"))).toBe(true);
  });

  it("sends a reader who already has an account to the demo's own pricing visit", () => {
    // Owner, 19 Dec 2026: "catagory choose then view demo me 5 then payment then onboarding" - the account step is
    // behind this reader, so the tour's last step is payment, not the chooser the 18 Dec exit looped back to.
    const href = demoExitHref({ category: "engineering", signedIn: true });
    expect(href).toBe(demoPricingHref("engineering"));
    expect(isDemoOriginTarget(href)).toBe(true);
    // A same-site path the pricing page's own validator accepts, carrying the demo's return state for a reader who
    // does not pay.
    expect(safeInternalPath(href)).toBe(href);
    const next = new URL(href, "https://x.test").searchParams.get("next");
    expect(safeInternalPath(next)).toBe("/demo?category=engineering&phase=post_pricing");
  });

  it("keeps a guest's exit at sign-up and never sends either reader through onboarding from here", () => {
    const guest = demoExitHref({ category: "engineering", signedIn: false });
    expect(guest.startsWith("/signup?")).toBe(true);
    expect(guest.includes("/pricing")).toBe(false);
    const signedIn = demoExitHref({ category: "engineering", signedIn: true });
    expect(signedIn.startsWith("/pricing?")).toBe(true);
    expect(signedIn.includes("/signup")).toBe(false);
    // Onboarding is where payment lands, not where the tour ends: the tour hands over the payment visit and nothing
    // else, so a reader who closes the payment sheet comes back to the demo's return state.
    for (const signedInFlag of [false, true]) {
      expect(demoExitHref({ category: "engineering", signedIn: signedInFlag }).includes("/onboarding")).toBe(false);
    }
  });

  it("counts the fifth of five steps as the last one", () => {
    expect(isDemoLastStep(0)).toBe(false);
    expect(isDemoLastStep(3)).toBe(false);
    expect(isDemoLastStep(4)).toBe(true);
    expect(isDemoLastStep(DEMO_STEP_COUNT - 1, DEMO_STEP_COUNT)).toBe(true);
    expect(isDemoLastStep(4, 0)).toBe(false);
  });
});

describe("telling the demo's own entry apart", () => {
  it("needs the explicit marker on the demo URL", () => {
    expect(isDemoEntryTarget(demoEntryHref())).toBe(true);
    expect(isDemoEntryTarget("/demo?demo=1&category=engineering")).toBe(true);
    expect(isDemoEntryTarget("/demo")).toBe(false);
    expect(isDemoEntryTarget("/demo?demo=0")).toBe(false);
    expect(isDemoEntryTarget("/demo?category=engineering")).toBe(false);
    // The same marker on another path is not the chooser's arrival, and a lookalike path is not /demo.
    expect(isDemoEntryTarget("/pricing?demo=1")).toBe(false);
    expect(isDemoEntryTarget("/jobs?demo=1")).toBe(false);
    expect(isDemoEntryTarget("/demo-archive?demo=1")).toBe(false);
    expect(isDemoEntryTarget("/demo/preview?demo=1")).toBe(false);
    expect(isDemoEntryTarget(null)).toBe(false);
    expect(isDemoEntryTarget(undefined)).toBe(false);
  });

  it("is not confused with the other two marked arrivals", () => {
    expect(isDemoOriginTarget(demoEntryHref())).toBe(false);
    expect(isDemoOnboardingTarget(demoEntryHref())).toBe(false);
    expect(isDemoEntryTarget(demoPricingHref("engineering"))).toBe(false);
  });
});

describe("telling the demo's pricing visit apart", () => {
  it("needs the explicit marker on a pricing URL", () => {
    expect(isDemoOriginTarget(demoPricingHref("engineering"))).toBe(true);
    expect(isDemoOriginTarget("/pricing?next=%2Fjobs")).toBe(false);
    expect(isDemoOriginTarget("/pricing")).toBe(false);
    expect(isDemoOriginTarget("/demo?category=engineering")).toBe(false);
    expect(isDemoOriginTarget("https://careermonke.com/pricing?demo=1")).toBe(false);
    expect(isDemoOriginTarget(null)).toBe(false);
  });

  it("only reads the resume flag as the value the funnel sets", () => {
    expect(requiresResumeOnboarding("1")).toBe(true);
    expect(requiresResumeOnboarding("true")).toBe(false);
    expect(requiresResumeOnboarding(null)).toBe(false);
  });
});

describe("the flags the card and filter lanes read", () => {
  it("is all off outside the demo", () => {
    expect(DEMO_FLAGS_OFF.demoActive).toBe(false);
    expect(DEMO_FLAGS_OFF.demoCardsUnblocked).toBe(false);
    expect(DEMO_FLAGS_OFF.demoOneOpenRestMasked).toBe(false);
    expect(DEMO_FLAGS_OFF.demoFiltersHidden).toBe(false);
  });

  it("hides the filter bar on the category step", () => {
    const flags = demoFlagsFor({ category: "", phase: "category" });
    expect(flags.demoActive).toBe(true);
    expect(flags.demoFiltersHidden).toBe(true);
    expect(flags.demoCardsUnblocked).toBe(false);
    expect(flags.demoOneOpenRestMasked).toBe(false);
  });

  it("unblocks every card while the five steps run", () => {
    const flags = demoFlagsFor({ category: "engineering", phase: "tour", openJobId: "job-1" });
    expect(flags.demoCardsUnblocked).toBe(true);
    expect(flags.demoOneOpenRestMasked).toBe(false);
    expect(flags.demoFiltersHidden).toBe(false);
    // No single open job while the tour runs: every card is open.
    expect(flags.demoOpenJobId).toBeNull();
  });

  it("leaves exactly one job open after the pricing return", () => {
    const flags = demoFlagsFor({ category: "engineering", phase: "post_pricing", openJobId: "job-1" });
    expect(flags.demoCardsUnblocked).toBe(false);
    expect(flags.demoOneOpenRestMasked).toBe(true);
    expect(flags.demoOpenJobId).toBe("job-1");
    expect(flags.demoCategory).toBe("engineering");
  });
});

describe("the retired /demo address", () => {
  it("sends a session to the gated feed", () => {
    expect(demoRetiredTarget(true)).toBe("/jobs");
  });

  it("sends a guest to the login door with /jobs as its returnTo", () => {
    expect(demoRetiredTarget(false)).toBe("/login?returnTo=%2Fjobs");
    // The same door every other guest uses: /jobs stays gated (owner, 13 Dec, "login jaroori he").
    expect(
      getValidReturnUrl(
        new URL(demoRetiredTarget(false), "https://careermonke.com").searchParams.get("returnTo"),
        "/"
      )
    ).toBe("/jobs");
  });
});
