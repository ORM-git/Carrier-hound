// @vitest-environment jsdom
// The account menu used to label the account "FREE PLAN" from its own getProAccessStatus() call, and before
// that from a bare isPro boolean. Both made it a second entitlement source next to the page it sits in, which
// is how a Pro chip ended up on a Free account (owner report, 15 Dec). It now takes the page's answer as a
// prop and never reads a plan itself, and an answer it does not have states no plan at all.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: () => {} }) }));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "u-1", email: "payer@example.invalid" } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      signOut: async () => ({}),
    },
  }),
}));

import UserMenu from "@/components/UserMenu";

async function openMenu(props: { isPro?: boolean } = {}) {
  render(<UserMenu {...props} />);
  const trigger = await waitFor(() => screen.getByRole("button", { name: "User account menu" }));
  fireEvent.click(trigger);
  await waitFor(() => expect(screen.getByText("Signed in as")).toBeTruthy());
}

afterEach(() => cleanup());

describe("the account menu states the plan it is given, and nothing when it is not given one", () => {
  it("no answer shows no plan label", async () => {
    await openMenu();
    expect(screen.queryByText("FREE PLAN")).toBeNull();
    expect(screen.queryByText("PRO ACTIVE")).toBeNull();
  });

  it("a Free answer says FREE PLAN", async () => {
    await openMenu({ isPro: false });
    expect(screen.getByText("FREE PLAN")).toBeTruthy();
    expect(screen.queryByText("PRO ACTIVE")).toBeNull();
  });

  it("a Pro answer says PRO ACTIVE", async () => {
    await openMenu({ isPro: true });
    expect(screen.getByText("PRO ACTIVE")).toBeTruthy();
    expect(screen.queryByText("FREE PLAN")).toBeNull();
  });
});
