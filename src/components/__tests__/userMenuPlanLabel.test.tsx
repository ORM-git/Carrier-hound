// @vitest-environment jsdom
// Sibling 5 of issue row 39. UserMenu labelled the account "FREE PLAN" from getProAccessStatus()
// without carrying isDefinitive, so a paying user on a slow or failed read saw their account menu say
// FREE PLAN. Only a definitive answer may label the account.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const billing = vi.hoisted(() => ({ getProAccessStatus: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => billing);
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

async function openMenu() {
  render(<UserMenu />);
  const trigger = await waitFor(() => screen.getByRole("button", { name: "User account menu" }));
  fireEvent.click(trigger);
  await waitFor(() => expect(screen.getByText("Signed in as")).toBeTruthy());
}

afterEach(() => cleanup());

describe("the account menu states a plan only when it is definitive", () => {
  it("a non-definitive answer shows no plan label", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: false, status: "unknown" });
    await openMenu();
    expect(screen.queryByText("FREE PLAN")).toBeNull();
    expect(screen.queryByText("PRO ACTIVE")).toBeNull();
  });

  it("a rejected read shows no plan label", async () => {
    billing.getProAccessStatus.mockRejectedValue(new Error("network"));
    await openMenu();
    expect(screen.queryByText("FREE PLAN")).toBeNull();
  });

  it("a definitive Free answer still says FREE PLAN", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: true, status: "none" });
    await openMenu();
    expect(screen.getByText("FREE PLAN")).toBeTruthy();
  });

  it("a definitive Pro answer still says PRO ACTIVE", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: true, isDefinitive: true, status: "active" });
    await openMenu();
    expect(screen.getByText("PRO ACTIVE")).toBeTruthy();
  });
});
