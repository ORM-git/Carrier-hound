// @vitest-environment jsdom
// 31 Dec 2026: the desktop edit drawers on /profile saved for a Free account. They now follow the rule of the resume and
// LinkedIn buttons beside them: a Free account goes to the plans and comes back to /profile.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({ push: vi.fn(), plan: vi.fn(), user: { id: "u-1", email: "r@example.invalid", user_metadata: {} } }));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: h.plan }));
const router = vi.hoisted(() => ({ push: h.push, replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router, useSearchParams: () => new URLSearchParams(), usePathname: () => "/profile" }));
vi.mock("@/lib/auth/session", () => ({ getAuthUser: async () => h.user, resolveAuthUser: async () => ({ status: "user", user: h.user }) }));
vi.mock("@/lib/resume/storage", () => ({ getCandidateProfile: async () => null, saveConfirmedCandidateProfile: vi.fn() }));
vi.mock("@/components/shell/LoggedInAppShell", () => ({ default: ({ children, isPro }: any) => <div data-testid="shell" data-pro={String(isPro)}>{children}</div> }));
vi.mock("@/components/profile/ProfileDrawers", () => ({ default: ({ section, activeDrawer }: any) => <div data-testid="drawer">{String(section ?? activeDrawer ?? "")}</div> }));
vi.mock("@/components/resume/ResumeUploadAndConfirm", () => ({ default: () => null }));

import ProfilePage from "@/app/profile/page";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const pressEveryEdit = async (plan: any, pro: string) => {
  h.plan.mockResolvedValue(plan);
  render(<ProfilePage />);
  await waitFor(() => expect(screen.getByTestId("shell").getAttribute("data-pro")).toBe(pro));
  const buttons = [...screen.getByTestId("desktop-profile-details").querySelectorAll<HTMLButtonElement>("button:not([role=tab])")];
  expect(buttons.length).toBeGreaterThan(8);
  for (const b of buttons) fireEvent.click(b);
  return buttons.length;
};

describe("the desktop edit buttons on /profile", () => {
  it("every one takes a Free account to the plans, with /profile as the way back, and opens no drawer", async () => {
    const pressed = await pressEveryEdit({ isPro: false, isDefinitive: true, status: "none" }, "false");
    expect(h.push.mock.calls).toEqual(Array(pressed).fill(["/pricing?next=%2Fprofile"]));
    expect(screen.queryByTestId("drawer")?.textContent ?? "").toBe("");
  });

  it.each([
    ["Pro", { isPro: true, isDefinitive: true, status: "active" }, "true"],
    ["not known", { isPro: false, isDefinitive: false, status: "unknown" }, "undefined"],
  ])("a plan that is %s opens the drawer as before", async (_label, plan, pro) => {
    await pressEveryEdit(plan, pro);
    expect(h.push).not.toHaveBeenCalled();
    expect(screen.getByTestId("drawer").textContent).not.toBe("");
  });
});
