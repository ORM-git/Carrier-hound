// @vitest-environment jsdom
/**
 * Owner, 14 Dec, on a live card: "Isme likho ki upload your resume to get the score." - the wording is his 28 Dec
 * line now ("upload your resume to see the score"); the rule below is the one that has not changed.
 *
 * The empty-score state used to be a dead end: the ring said "Not scored yet" and nothing on the card told the reader
 * what would change it. This is a reader with no resume, not a failure, and it is the same state a free reader sees.
 *
 * The rules these pin: the line appears only for a signed-in reader with no resume on a row the scorer never saw; it
 * is a full sentence in the card body, never truncated; a row that was scored (a real 0 included) and an unknown plan
 * keep their own state, because a resume cannot change either.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { LiveJob } from "@/lib/jobs/service";
import JobCardContent from "@/components/jobs/JobCardContent";

vi.mock("@/components/CookieNotice", () => ({ useCookieNoticeHeight: () => 0 }));
vi.mock("@/components/CompanyLogo", () => ({ default: () => null }));
vi.mock("@/components/jobs/JobAiToolsPanel", () => ({ default: () => null }));

const PROMPT = "Upload your resume to see the score.";

const base = {
  id: "resume-1",
  title: "Growth Marketer",
  company: "OpenAI",
  location: "Bengaluru, India",
  remote: false,
  remoteScope: "onsite",
  salary: "",
  category: "marketing",
  country: "IN",
  type: "Full-time",
  description: "",
  skills: [],
  applyUrl: "https://example.test/jobs/1",
  date: "",
  directSource: true,
  scoreBasis: "not-computed",
} as unknown as LiveJob;

function renderCard(overrides: Record<string, unknown> = {}, job: LiveJob = base) {
  return render(
    <JobCardContent
      job={job}
      index={0}
      isPro={false}
      isSaved={false}
      matchScore={null}
      signedIn
      isRecent={false}
      postedRelative={null}
      companyPills={[]}
      getTagColorClass={() => ""}
      formatRelativeTime={() => ""}
      handleToggleApplied={() => {}}
      handleSaveJob={() => {}}
      handleSelectJob={() => {}}
      handleLockedAction={() => {}}
      {...overrides}
    />,
  );
}

afterEach(cleanup);

describe("the empty-score card tells a reader with no resume what to do", () => {
  /* Owner, 28 Dec 2026, verbatim: "resume section ko bhi lock kardo jahan wo preview score b udhar dikhana okk and wo
     not scored yet wale part me likhna upload your resume to see the score". The slot that only named the empty state
     now carries the preview number and his line, and the sentence is no longer a link out of the funnel. */
  it("prints the preview score in the slot, and no line under it, and no failure state", () => {
    // Re-cut 29 Dec 2026 on the owner's instruction (verbatim: "Jidhar preview score he udhar upload your resume mat
    // likho."). The badge, its number and its label stay exactly as they were; the sentence that used to sit under it
    // is gone from this surface, so this cell now pins the badge AND the absence of the line. A cell that only stopped
    // asserting the text would pass on a card that drew neither.
    const { container } = renderCard({ resumeMissing: true });
    // "Not scored yet" was the state this slot used to print; the preview number is the answer now.
    expect(screen.queryByText("Not scored yet")).toBeNull();
    const panel = container.querySelector('[data-testid="card-score-preview"]');
    expect(panel).toBeTruthy();
    // The first card reads the head of the demo's ladder - the existing preview mechanism, not a new number.
    expect(panel!.querySelector('[data-testid="card-score-preview-number"]')!.textContent).toBe("95%");
    expect(panel!.textContent).toContain("PREVIEW SCORE");
    // Nothing beside the preview number asks for a resume any more, in this panel or anywhere on the card.
    expect(panel!.querySelector('[data-testid="card-resume-prompt"]')).toBeNull();
    expect(panel!.textContent).not.toContain(PROMPT);
    expect(screen.queryAllByText(PROMPT)).toHaveLength(0);
  });

  it("a Pro reader with no resume is told where the score is, on both layouts, and no card control leaves the feed", () => {
    // Re-cut 29 Dec 2026 on the owner's words: "Resume dena padega ... If nhi he to wahan likhdo ki upload your
    // resume to see the score." The sentence sits in the desktop score panel and in the phone's score slot - one
    // statement, one place - and nothing on the card links to /resume.
    // Re-cut again 29 Dec 2026: this cell now renders a row that CARRIES a computed score, because the owner's
    // sentence is about a resume being the thing between the reader and the number. On a row the scorer never saw the
    // sentence is false - uploading cannot produce a score the row will not get until the feed is ranked again - and
    // the cell below pins what that row says instead.
    const scored = { ...base, scoreBasis: "computed" } as unknown as LiveJob;
    const { container } = renderCard({ isPro: true, resumeMissing: true, matchScore: 82 }, scored);
    const panel = container.querySelector('[data-testid="card-score-unavailable"]');
    expect(panel, "the Pro reader's desktop score panel did not render").toBeTruthy();
    expect(panel!.querySelector('[data-testid="card-score-prompt"]')!.textContent?.trim()).toBe(PROMPT);
    const phoneSlot = container.querySelector('[data-testid="mobile-card-score-unavailable"]');
    expect(phoneSlot, "the phone's score slot did not render").toBeTruthy();
    expect(phoneSlot!.getAttribute("data-state")).toBe("resume-prompt");
    expect(phoneSlot!.textContent?.trim()).toBe(PROMPT);
    // The sentence is stated once: the fact-chip rows do not repeat it in this state.
    expect(container.querySelector('[data-testid="card-resume-prompt"]')).toBeNull();
    expect(container.querySelector('[data-testid="card-resume-prompt-mobile"]')).toBeNull();
    expect(container.querySelector('a[href="/resume"]')).toBeNull();
  });

  it("a row the scorer never saw says so, and does not ask for a resume it cannot use", () => {
    // 29 Dec 2026. On the deadline fallback's wider set the server never ranked the row: it stays unscored until the
    // feed is ranked again, so "upload your resume to see the score" promises something uploading cannot produce. The
    // line names the row's own fact in words a person understands - no internal rung, nothing implying the reader did
    // anything wrong, and nothing implying waiting will fix it, because neither is true.
    const { container } = renderCard({ isPro: true, resumeMissing: true });
    const panel = container.querySelector('[data-testid="card-score-unavailable"]');
    expect(panel, "the Pro reader's desktop score panel did not render").toBeTruthy();
    const prompt = panel!.querySelector('[data-testid="card-score-prompt"]');
    expect(prompt!.textContent?.trim()).toBe("This job is outside the current ranking.");
    expect(panel!.textContent).not.toContain(PROMPT);
    const phoneSlot = container.querySelector('[data-testid="mobile-card-score-unavailable"]');
    expect(phoneSlot!.textContent?.trim()).toBe("This job is outside the current ranking.");
    // And the promise is gone from the whole card, not just from the slot that says it loudest.
    expect(screen.queryAllByText(PROMPT)).toHaveLength(0);
  });

  /* The lock: this chip was the last control on the card that led out of the funnel to the free /resume page, while
     the card body and Apply open the payment page. It keeps its place and its sentence and stops being a link.

     Both widths are checked here because the two states draw the chip in different places: the laptop's line lives in
     the score panel and its chip is not drawn at all, while the phone's chip is drawn - so the phone is the only card
     body in this state that could still carry the door, and this is the cell that fails if it comes back. */
  it("does not link to the resume page from a free reader's card", () => {
    // Re-cut 29 Dec 2026: in this state the card no longer draws the prompt at all (owner: no upload line beside a
    // preview score), so the door this cell guards is gone by construction. It still pins the absence of the link, and
    // it now pins the badge, so a card that rendered nothing at all cannot pass it.
    const { container } = renderCard({ resumeMissing: true });
    expect(container.querySelector('a[href="/resume"]')).toBeNull();
    expect(container.querySelector('[data-testid="card-score-preview"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="card-resume-prompt"]')).toBeNull();
    expect(container.querySelector('[data-testid="card-resume-prompt-mobile"]')).toBeNull();
  });

  /* The other state that draws the laptop chip: while the demo's example score is on the page the panel names the
     resume instead of carrying the preview, so the chip is what the reader sees - and it is locked there too. */
  it("locks the laptop chip while the example score is on the page", () => {
    const { container } = renderCard({
      resumeMissing: true,
      scoreDescription: "Example score: what your match will look like once your resume is in.",
    });
    const chip = container.querySelector('[data-testid="card-resume-prompt"]');
    expect(chip).toBeTruthy();
    expect(chip!.textContent?.trim()).toBe("Add your resume for your own score.");
    expect(chip!.querySelector("a")).toBeNull();
  });

  /* The ladder is read by the card's position in the list, so a card further down reads its own rung rather than the
     same number every card. */
  it("reads the ladder by position", () => {
    const { container } = renderCard({ resumeMissing: true, index: 1 });
    expect(container.querySelector('[data-testid="card-score-preview-number"]')!.textContent).toBe("92%");
  });

  /* The phone carries the sentence under its badge now (owner, 28 Dec 2026: "uskoo niche dikhaoo jiska blurred he"),
     and the same number, drawn by the gauge the phone already uses for a score. */
  it("shows the same number, and no line, on the phone card", () => {
    // Re-cut 29 Dec 2026 (owner: "Jidhar preview score he udhar upload your resume mat likho."). Same number, same
    // badge; the full-width line that used to sit under it is gone.
    const { container } = renderCard({ resumeMissing: true });
    const phone = container.querySelector('[data-testid="mobile-card-score-preview"]');
    expect(phone).toBeTruthy();
    expect(phone!.getAttribute("aria-label")).toContain("95%");
    expect(container.querySelector('[data-testid="card-resume-prompt-mobile"]')).toBeNull();
    expect(container.textContent).not.toContain(PROMPT);
  });

  /* Owner report, 20 Dec: a Free feed with the demo's example score on the first card read as broken, because the
     cards below it said "Not scored yet" and "Upload your resume to get the score" beside a percentage. While the
     example framing is on screen the empty slot names the true state instead of a failure. Fails against the copy
     that printed the failure sentence on every unscored card. */
  it("names the resume, not a failure, while the example score is on the page", () => {
    renderCard({
      resumeMissing: true,
      scoreDescription: "Example score: what your match will look like once your resume is in.",
    });
    expect(screen.getAllByText("Score needs your resume").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Add your resume for your own score.").length).toBeGreaterThan(0);
    expect(screen.queryByText("Not scored yet")).toBeNull();
    expect(screen.queryByText(PROMPT)).toBeNull();
  });

  it("suppresses both resume prompts and the resume label when the resume read failed", () => {
    renderCard(
      { resumeMissing: true, scoreDescription: "Example score" },
      { ...base, scoreBasis: "read-failed" },
    );
    expect(screen.queryByTestId("card-resume-prompt")).toBeNull();
    expect(screen.queryByTestId("card-resume-prompt-mobile")).toBeNull();
    expect(screen.queryAllByText("Score needs your resume")).toHaveLength(0);
    expect(screen.getAllByText("Not scored yet").length).toBeGreaterThan(0);
  });

  /* The boundary: past the demo there is no example on the page, so the card's own preview is what the slot carries
     and the example wording must not appear. */
  it("keeps the card's own preview when no example score is on the page, and writes no line beside it", () => {
    // Re-cut 29 Dec 2026: the boundary this cell guards is still the same one (the card's own preview, not the demo's
    // example wording), but the card no longer writes a sentence on that surface at all.
    const { container } = renderCard({ resumeMissing: true });
    expect(container.querySelector('[data-testid="card-score-preview"]')).toBeTruthy();
    expect(screen.queryAllByText(PROMPT)).toHaveLength(0);
    expect(screen.queryByText("Score needs your resume")).toBeNull();
    expect(screen.queryByText("Add your resume for your own score.")).toBeNull();
  });


  it("never shows a Pro reader the preview number, and never shows it beside the sentence", () => {
    // Re-cut 29 Dec 2026: the rule that a Pro reader gets no preview number is unchanged; what changed is that the
    // sentence now lives in the panel, and the two must never appear together (main's explicit check).
    // Re-cut again 29 Dec 2026: a computed-score row, because the sentence this cell is about now appears only where a
    // resume is genuinely what stands between the reader and a number. On an unranked row the slot carries the reason
    // line instead, and the "never beside a number" rule is pinned there by the cell above.
    const scoredRow = { ...base, scoreBasis: "computed" } as unknown as LiveJob;
    const { container } = renderCard({ isPro: true, resumeMissing: true, matchScore: 74 }, scoredRow);
    expect(container.querySelector('[data-testid="card-score-preview"]')).toBeNull();
    expect(container.querySelector('[data-testid="mobile-card-score-preview"]')).toBeNull();
    expect(container.querySelector('[data-testid="card-score-preview-number"]')).toBeNull();
    const panel = container.querySelector('[data-testid="card-score-unavailable"]');
    expect(panel!.textContent).toContain(PROMPT);
    expect(panel!.textContent).not.toMatch(/\d+%/);
  });

  /* Owner, 29 Dec 2026 (verbatim): "If nhi he to wahan likhdo ki upload your resume to see the score." That is
     unconditional, so the reader's resume state outranks the row's score. A Pro reader with no resume gets the
     sentence on a row that already carries a computed number, at both widths, and the number is not drawn. */
  it("gives a Pro reader with no resume the sentence on a computed-score row, not the number", () => {
    const { container } = renderCard(
      { isPro: true, resumeMissing: true, matchScore: 88 },
      { ...base, scoreBasis: "computed" } as LiveJob
    );
    expect(container.querySelector('[data-testid="card-score-prompt"]')?.textContent).toBe(PROMPT);
    expect(container.querySelector('[data-testid="mobile-card-score-unavailable"]')?.textContent).toBe(PROMPT);
    expect(container.querySelector('[data-testid="card-score"]')).toBeNull();
    expect(container.querySelector('[data-testid="mobile-card-score"]')).toBeNull();
    expect(container.textContent).not.toContain("88%");
  });

  it("says nothing to a reader who has a resume", () => {
    renderCard({ resumeMissing: false });
    expect(screen.queryByText(PROMPT)).toBeNull();
  });

  it("does not prompt over a real score, including a computed zero", () => {
    renderCard({ resumeMissing: true, matchScore: 0 }, { ...base, scoreBasis: "computed-zero" } as LiveJob);
    expect(screen.queryByText(PROMPT)).toBeNull();
    // A computed zero is an answer: the card draws the ring, not the placeholder the prompt belongs to.
    expect(screen.queryByText("Not scored yet")).toBeNull();
  });

  it("leaves the unknown-plan state alone: a resume cannot confirm a plan", () => {
    renderCard({ resumeMissing: true, scoreUnavailable: true });
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect(screen.getAllByText("Plan unconfirmed").length).toBeGreaterThan(0);
  });
});
