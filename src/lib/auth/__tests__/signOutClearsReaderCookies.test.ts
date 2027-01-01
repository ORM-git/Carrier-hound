// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Row 578 (1 Jan 2027): sign-out left the reader's demo state on the device.
 *
 * The category and its owner stamp were already bound to the reader who made them, so a second person never inherited
 * the pick - that half was true and stays true. What was not true is that the device was clean after sign-out: the
 * category, its owner stamp, the arrival marker and the onboarding-replaced mark all survived, so the next reader
 * arrived at a browser still carrying someone else's category.
 *
 * The cell below fails on the build before this change: none of the four is cleared, and the assertion on the first
 * name is what reports it.
 */
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { signOut: () => Promise.resolve({ error: null }) } }),
}));

import { signOutUser } from "../session";

const DEMO_CATEGORY = "cm_demo_category";
const DEMO_CATEGORY_OWNER = "cm_demo_category_owner";
const DEMO_WINDOW = "cm_demo_window";
const ONB_REPLACED = "cm_onb_replaced";
/** Not the reader's state: a cookie that belongs to the device and must survive sign-out. */
const UNRELATED = "cm_offer_v";

function cookieNames(): string[] {
  return document.cookie
    .split(";")
    .map((part) => part.split("=")[0]?.trim())
    .filter((name): name is string => Boolean(name));
}

beforeEach(() => {
  localStorage.clear();
  for (const name of cookieNames()) {
    document.cookie = `${name}=; path=/; max-age=0`;
  }
  document.cookie = `${DEMO_CATEGORY}=design; path=/`;
  document.cookie = `${DEMO_CATEGORY_OWNER}=reader-one; path=/`;
  document.cookie = `${DEMO_WINDOW}=1; path=/`;
  document.cookie = `${ONB_REPLACED}=1; path=/`;
  document.cookie = `${UNRELATED}=2; path=/`;
});

describe("signOutUser clears the reader's demo state", () => {
  it("leaves none of the four on the device, and leaves an unrelated cookie alone", async () => {
    expect(cookieNames()).toEqual(expect.arrayContaining([DEMO_CATEGORY, DEMO_CATEGORY_OWNER, DEMO_WINDOW, ONB_REPLACED]));

    await signOutUser();

    const after = cookieNames();
    expect(after).not.toContain(DEMO_CATEGORY);
    expect(after).not.toContain(DEMO_CATEGORY_OWNER);
    expect(after).not.toContain(DEMO_WINDOW);
    expect(after).not.toContain(ONB_REPLACED);
    expect(after).toContain(UNRELATED);
  });

  it("negative control: a build that only purges local storage leaves all four set", async () => {
    // The before-state is what the old sign-out produced. This asserts the fixture is real rather than empty, so the
    // first test cannot pass by clearing nothing.
    expect(cookieNames()).toEqual(expect.arrayContaining([DEMO_CATEGORY, DEMO_CATEGORY_OWNER, DEMO_WINDOW, ONB_REPLACED]));
  });
});
