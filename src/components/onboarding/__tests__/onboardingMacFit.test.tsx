// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import OnboardingStep1 from "../OnboardingStep1";
import OnboardingStep2 from "../OnboardingStep2";

vi.mock("@/config/onboarding", () => ({
  isOnboardingStep2EnabledClient: () => true,
}));
vi.mock("react-toastify", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const step1Props = {
  roles: [],
  onToggleRole: () => {},
  onRemoveRole: () => {},
  employmentTypes: [],
  onToggleEmploymentType: () => {},
  country: "",
  onSelectCountry: () => {},
  openToRemote: false,
  onToggleOpenToRemote: vi.fn(),
  workAuth: "",
  onSelectWorkAuth: () => {},
  onNext: () => {},
};

function getRightPanelSection(container: HTMLElement): HTMLElement {
  const section = Array.from(container.querySelectorAll("section")).find((s) =>
    s.className.includes("min-h-screen")
  );
  if (!section) throw new Error("right panel section not found");
  return section as HTMLElement;
}

function getDesktopBottomBar(container: HTMLElement): HTMLElement {
  const bar = Array.from(container.querySelectorAll("div")).find(
    (d) =>
      d.className.includes("backdrop-blur-md") &&
      d.className.includes("p-6") &&
      d.className.includes("mt-6")
  );
  if (!bar) throw new Error("desktop bottom navigation bar not found");
  return bar as HTMLElement;
}

function getFormContainer(container: HTMLElement): HTMLElement {
  const el = Array.from(container.querySelectorAll("div")).find((d) =>
    d.className.includes("max-w-xl w-full mx-auto px-8")
  );
  if (!el) throw new Error("form container not found");
  return el as HTMLElement;
}

function expectMacFitContract(container: HTMLElement) {
  // The right panel must not be its own scroll container: document-level
  // scroll lets the sticky bottom bar stay in view at short viewport heights.
  expect(getRightPanelSection(container).className).not.toContain("overflow-y-auto");

  // The Next / Save bar sticks above the cookie notice on desktop and
  // compresses its padding on short (Mac-sized) viewports.
  const barClass = getDesktopBottomBar(container).className;
  expect(barClass).toContain("lg:sticky");
  expect(barClass).toContain("lg:bottom-[var(--cm-cookie-notice-height,0px)]");
  expect(barClass).toContain("lg:z-30");
  expect(barClass).toContain("[@media(max-height:820px)]:p-3");
  expect(barClass).toContain("[@media(max-height:820px)]:mt-2");

  // The form container tightens vertical spacing on short viewports.
  const formClass = getFormContainer(container).className;
  expect(formClass).toContain("[@media(max-height:820px)]:py-3");
  expect(formClass).toContain("[@media(max-height:820px)]:space-y-4");
}

describe("onboarding Mac-fit contract", () => {
  it("OnboardingStep1 keeps the Next bar visible above the cookie notice on short desktop viewports", () => {
    const { container } = render(<OnboardingStep1 {...step1Props} />);
    expectMacFitContract(container);
  });

  it("OnboardingStep2 keeps the Save bar visible above the cookie notice on short desktop viewports", () => {
    const { container } = render(
      <OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />
    );
    expectMacFitContract(container);
  });
});
