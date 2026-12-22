// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { render, fireEvent, screen, cleanup, waitFor } from "@testing-library/react";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import OnboardingStep2, { describeResumeParse } from "@/components/onboarding/OnboardingStep2";

const FLAG = "NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED";
const originalFetch = globalThis.fetch;

function renderStep2() {
  return render(<OnboardingStep2 onBack={vi.fn()} onFinish={vi.fn()} isSaving={false} authToken="tok" />);
}

function pickFile(name = "Profile.pdf", type = "application/pdf") {
  const input = screen.getByTestId("input-resume-file") as HTMLInputElement;
  const file = new File(["%PDF-1.7 test"], name, { type });
  fireEvent.change(input, { target: { files: [file] } });
}

beforeEach(() => {
  process.env[FLAG] = "true";
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  delete process.env[FLAG];
});

describe("Onboarding Step 2: resume or LinkedIn PDF", () => {
  it("tells users they can upload their LinkedIn 'Save to PDF' file in the same box", () => {
    renderStep2();
    // Heading renders once per breakpoint tree (desktop + mobile/tablet); check the desktop copy by its stable id.
    expect(document.getElementById("resume-card-title")?.textContent).toBe("Upload resume or LinkedIn PDF");
    const hint = screen.getByTestId("resume-linkedin-hint").textContent || "";
    expect(hint).toMatch(/LinkedIn profile/);
    expect(hint).toMatch(/More/);
    expect(hint).toMatch(/Save to PDF/);
    // Same single upload input, same accepted types
    expect(screen.getAllByTestId("input-resume-file")).toHaveLength(1);
    expect((screen.getByTestId("input-resume-file") as HTMLInputElement).accept).toContain(".pdf");
  });

  it("while the real request is pending: one request, honest processing status, no percentage, no second upload or finish", async () => {
    let release!: (r: Response) => void;
    const fetchMock = vi.fn(() => new Promise<Response>((r) => (release = r)));
    globalThis.fetch = fetchMock as any;
    const onFinish = vi.fn();
    render(<OnboardingStep2 onBack={vi.fn()} onFinish={onFinish} isSaving={false} authToken="tok" />);
    pickFile();
    // The page now reads the picked bytes before it posts, so the request lands a microtask after the change event.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Uploading and reading your resume...")).toBeTruthy();
    const visible = document.body.cloneNode(true) as HTMLElement;
    visible.querySelectorAll("style").forEach((s) => s.remove()); // CSS keyframes are not user-visible text
    expect(visible.textContent).not.toMatch(/\d+\s*%/);
    // The dropzone/input is replaced while pending, so no concurrent duplicate upload can start.
    expect(screen.queryByTestId("input-resume-file")).toBeNull();
    const finish = screen.queryByTestId("btn-onboarding-finish");
    if (finish) fireEvent.click(finish);
    expect(onFinish).not.toHaveBeenCalled();

    // A failed parse is not a saved resume: the file is on record, but nothing was read out of it, so the step says
    // so instead of printing "Resume saved" over a resume the scorer has nothing from.
    release(new Response(JSON.stringify({ ok: true, fileName: "Profile.pdf", parse: { status: "failed", source: "rules", reason: "no_text" } }), { status: 200 }));
    await waitFor(() => expect(screen.getByTestId("resume-unreadable-mobile").textContent).toMatch(/couldn't read this file/));
    expect(screen.queryByTestId("resume-success-mobile")).toBeNull();
    expect(screen.getByTestId("resume-parse-status-mobile").textContent).toMatch(/Upload a PDF or DOCX/);
    expect(screen.queryByText("Uploading and reading your resume...")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows what was read after a parsed upload", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          fileName: "Profile.pdf",
          parse: { status: "parsed", source: "rules", jobTitle: "Senior Data Analyst", skillsCount: 4, topSkills: ["Python"], yearsOfExperience: 8.4 },
        }),
        { status: 200 }
      )
    ) as any;
    renderStep2();
    pickFile();
    await waitFor(() => expect(screen.getByTestId("resume-parse-status")).toBeTruthy());
    const status = screen.getByTestId("resume-parse-status");
    expect(status.getAttribute("data-status")).toBe("parsed");
    expect(status.textContent).toBe(
      "We read Senior Data Analyst · 4 skills · 8.4 yrs experience. We'll use this to rank your recommended jobs."
    );
    expect(screen.getByTestId("resume-success").textContent).toMatch(/Resume saved/);
    expect(screen.getByTestId("btn-onboarding-finish").textContent).toBe("Continue to Jobs");
  });

  it("a scanned PDF is saved, explained without an error, and the user can finish", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true, fileName: "scan.pdf", parse: { status: "failed", reason: "scanned_pdf" } }), { status: 200 })
    ) as any;
    renderStep2();
    pickFile("scan.pdf");
    await waitFor(() => expect(screen.getByTestId("resume-parse-status")).toBeTruthy());
    expect(screen.queryByTestId("resume-error")).toBeNull();
    expect(screen.getByTestId("resume-parse-status").textContent).toMatch(/scanned image/);
    expect((screen.getByTestId("btn-onboarding-finish") as HTMLButtonElement).disabled).toBe(false);
  });

  it("an older server response without `parse` still shows 'Resume saved' and no parse line", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, fileName: "cv.pdf" }), { status: 200 })) as any;
    renderStep2();
    pickFile("cv.pdf");
    await waitFor(() => expect(screen.getByTestId("resume-success")).toBeTruthy());
    expect(screen.queryByTestId("resume-parse-status")).toBeNull();
  });

  it("flag off: unchanged Coming soon cards, no upload box and no LinkedIn hint", () => {
    process.env[FLAG] = "false";
    renderStep2();
    expect(screen.queryByTestId("input-resume-file")).toBeNull();
    expect(screen.queryByTestId("resume-linkedin-hint")).toBeNull();
    // 2 placeholder cards (LinkedIn, Resume) rendered once per breakpoint tree (desktop + mobile/tablet) = 4.
    expect(screen.getAllByText("Coming soon").length).toBe(4);
  });
});

describe("describeResumeParse", () => {
  it("covers parsed, failed and unavailable", () => {
    expect(describeResumeParse({ status: "parsed" })).toBe("We'll use your resume to rank your recommended jobs.");
    expect(describeResumeParse({ status: "parsed", skillsCount: 1 })).toMatch(/^We read 1 skill\./);
    // The generic sentence is what a reloaded failed row shows too (the stored reason folds to parse_error), and the
    // step no longer lets that reader continue - so it has to say the file was not read and what to do about it.
    expect(describeResumeParse({ status: "failed", reason: "no_text" })).toMatch(/couldn't read this file/);
    expect(describeResumeParse({ status: "failed", reason: "no_text" })).toMatch(/Upload a PDF or DOCX/);
    expect(describeResumeParse({ status: "unavailable" })).toMatch(/couldn't read your resume for recommendations/);
    expect(describeResumeParse({ status: "unavailable", reason: "not_stored" })).toMatch(/couldn't save what we read/);
    expect(describeResumeParse(null)).toBeNull();
  });

  it("says what was found, not that the parse failed, when the file reads but has no resume in it", () => {
    // Measured 19 Dec 2026: a reader uploaded an application form and was told the parse had failed at a file we read
    // perfectly. "We couldn't read details from this file" is the sentence for a file we could not read at all.
    const said = describeResumeParse({ status: "failed", reason: "not_a_resume" })!;
    expect(said).toMatch(/doesn't look like a resume/);
    expect(said).not.toMatch(/couldn't read details/);
    // A genuine resume the rules cannot read lands in the same state, so the sentence has to leave that reader a way
    // forward rather than telling them their CV is not a CV.
    expect(said).toMatch(/re-export it and upload it again/);
  });

  it("says the file's text could not be decoded when it is an encoding artifact", () => {
    const said = describeResumeParse({ status: "failed", reason: "garbled_text" })!;
    expect(said).toMatch(/not make words of it/);
    expect(said).toMatch(/Re-export it as a PDF/);
    expect(said).not.toMatch(/couldn't read details/);
    expect(said).not.toMatch(/scanned image/);
  });

  it("keeps the scanned and the generic sentences apart from both", () => {
    expect(describeResumeParse({ status: "failed", reason: "scanned_pdf" })).toMatch(/scanned image/);
    const generic = describeResumeParse({ status: "failed", reason: "parse_error" })!;
    expect(generic).toMatch(/couldn't read this file/);
    expect(generic).toMatch(/Upload a PDF or DOCX/);
    expect(generic).not.toMatch(/scanned image/);
  });
});
