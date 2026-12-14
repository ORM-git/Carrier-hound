// @vitest-environment jsdom
// Parent, 14 Dec: "lock when definitively Free, no lock when unknown or Pro, and the click behaves as it already
// does." A lock on a reader we know is Free is true; a lock on a plan we have not read is a claim. These render
// both surfaces in all three states and check every Apply control on the page, so a future edit that drops the
// lock from one branch (the sticky bar was the one that had it on the wrong branch) fails here.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import JobCardContent from "@/components/jobs/JobCardContent";
import JobDetailView from "@/components/jobs/JobDetailView";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

const job = {
  id: "apply-1",
  title: "Account Director, Digital Natives",
  company: "OpenAI",
  location: "Delhi, India",
  remote: true,
  remoteScope: "remote",
  salary: "₹40,00,000",
  category: "engineering",
  country: "IN",
  type: "Full-time",
  description: "You bring 7+ years of experience in account management.",
  skills: [],
  applyUrl: "https://example.test/jobs/1",
  date: "",
  directSource: true,
} as unknown as LiveJob;

function renderCard(props: { isPro: boolean; planUnknown?: boolean }) {
  return render(
    <JobCardContent
      job={job}
      index={0}
      isPro={props.isPro}
      planUnknown={props.planUnknown}
      locationVisible
      salaryVisible
      isSaved={false}
      matchScore={72}
      cardZeroSkills={false}
      isRecent={false}
      postedRelative={null}
      companyPills={[]}
      getTagColorClass={() => ""}
      formatRelativeTime={() => ""}
      handleHideJob={() => {}}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
    />,
  );
}

function renderDetail(props: { isPro: boolean; planUnknown?: boolean }) {
  return render(
    <JobDetailView
      job={job}
      candidate={null}
      user={null}
      isPro={props.isPro}
      planUnknown={props.planUnknown}
      isSaved={false}
      onSave={() => {}}
      onApply={() => {}}
      onBack={() => {}}
    />,
  );
}

/** Every Apply control on the page, with whether it carries a lock. */
function applyControls(): { text: string; locked: boolean }[] {
  return Array.from(document.querySelectorAll("a,button"))
    .filter((el) => {
      const t = (el.textContent || "").replace(/\s+/g, "").toLowerCase();
      return t === "apply" || t === "applynow" || t === "applynowapply";
    })
    .map((el) => ({
      text: (el.textContent || "").replace(/\s+/g, " ").trim(),
      locked: el.querySelector(".lucide-lock") !== null,
    }));
}

afterEach(cleanup);

describe("the Apply control in each plan state", () => {
  it("card: a definitively Free reader sees a lock on every Apply", () => {
    renderCard({ isPro: false });
    const controls = applyControls();
    expect(controls.length).toBeGreaterThan(0);
    expect(controls.every((c) => c.locked)).toBe(true);
  });

  it("card: an unknown plan gets no lock, because we have not read it", () => {
    renderCard({ isPro: false, planUnknown: true });
    const controls = applyControls();
    expect(controls.length).toBeGreaterThan(0);
    expect(controls.some((c) => c.locked)).toBe(false);
  });

  it("card: Pro gets no lock", () => {
    renderCard({ isPro: true });
    const controls = applyControls();
    expect(controls.length).toBeGreaterThan(0);
    expect(controls.some((c) => c.locked)).toBe(false);
  });

  it("detail: a definitively Free reader sees a lock on every Apply, the sticky bar included", () => {
    renderDetail({ isPro: false });
    const controls = applyControls();
    expect(controls.length).toBeGreaterThan(1);
    expect(controls.filter((c) => c.locked).length).toBe(controls.length);
  });

  it("detail: an unknown plan gets no lock", () => {
    renderDetail({ isPro: false, planUnknown: true });
    const controls = applyControls();
    expect(controls.length).toBeGreaterThan(1);
    expect(controls.some((c) => c.locked)).toBe(false);
  });

  it("detail: Pro gets no lock", () => {
    renderDetail({ isPro: true });
    const controls = applyControls();
    expect(controls.length).toBeGreaterThan(1);
    expect(controls.some((c) => c.locked)).toBe(false);
  });
});
