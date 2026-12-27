// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import OnboardingStep1 from "../OnboardingStep1";
import OnboardingStep2 from "../OnboardingStep2";
import JobFunctionBottomSheet from "../JobFunctionBottomSheet";
import { validateAndNormalizeLinkedInUrl } from "@/lib/onboarding/step2";
import {
  getFirstJobsMarkerKey,
  setFirstJobsMarker,
  hasFirstJobsMarker,
  clearFirstJobsMarker,
} from "../onboardingMarkers";

let isStep2Enabled = true;
vi.mock("@/config/onboarding", () => ({
  isOnboardingStep2EnabledClient: () => isStep2Enabled,
}));
vi.mock("react-toastify", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

beforeEach(() => {
  isStep2Enabled = true;
  localStorage.clear();
  sessionStorage.clear();
});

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

describe("OnboardingStep1 help controls", () => {
  it.each(["Info about remote preference", "Info about work authorization"])(
    "%s is a focusable button that toggles its help text",
    (label) => {
      render(<OnboardingStep1 {...step1Props} />);
      for (const btn of screen.getAllByRole("button", { name: label })) {
        expect(btn.tagName).toBe("BUTTON");
        expect(btn.getAttribute("type")).toBe("button");
        expect(btn.className).toContain("focus-visible:ring-2");
        btn.focus();
        expect(document.activeElement).toBe(btn);
      }
      const [btn] = screen.getAllByRole("button", { name: label });
      expect(btn.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(btn);
      expect(btn.getAttribute("aria-expanded")).toBe("true");
      expect(document.getElementById(btn.getAttribute("aria-controls")!)).not.toBeNull();
    },
  );

  it("help click does not toggle Open to Remote", () => {
    const onToggle = vi.fn();
    render(<OnboardingStep1 {...step1Props} onToggleOpenToRemote={onToggle} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Info about remote preference" })[0]);
    expect(onToggle).not.toHaveBeenCalled();
    // Renders once per breakpoint tree (desktop + mobile/tablet); either copy toggles the same state.
    fireEvent.click(screen.getAllByRole("button", { name: "Open to Remote" })[0]);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});

describe("OnboardingStep1 work authorization: {1}, {2}, {3}, {2,3}", () => {
  const A = "I am authorized to work without sponsorship.";
  const S = "I need visa sponsorship.";
  const O = "I have another work permit or authorization.";
  const filled = { ...step1Props, roles: ["Software Engineer"], employmentTypes: ["full-time"], country: "India" };

  // Stateful wrapper so taps accumulate like on the real page.
  function Harness({ initial = "" }: { initial?: string }) {
    const [workAuth, setWorkAuth] = React.useState(initial);
    return <OnboardingStep1 {...filled} workAuth={workAuth} onSelectWorkAuth={setWorkAuth} />;
  }
  // The mobile tree renders first; the desktop copy is display:none in a real browser.
  const option = (label: string) => screen.getAllByRole("button", { name: label })[0];
  const pressed = () => [A, S, O].filter((l) => option(l).getAttribute("aria-pressed") === "true");
  const next = () => screen.getByTestId("btn-onboarding-step1-next-mobile") as HTMLButtonElement;

  it("nothing is preselected and Next stays enabled: work authorization is optional", () => {
    render(<Harness />);
    expect(pressed()).toEqual([]);
    expect(next().disabled).toBe(false);
    fireEvent.click(option(S));
    expect(next().disabled).toBe(false);
  });

  it("2 and 3 combine; 1 clears them; 2 or 3 clear 1; re-tap deselects", () => {
    render(<Harness />);
    fireEvent.click(option(S));
    fireEvent.click(option(O));
    expect(pressed()).toEqual([S, O]);
    fireEvent.click(option(A));
    expect(pressed()).toEqual([A]);
    fireEvent.click(option(O));
    expect(pressed()).toEqual([O]);
    fireEvent.click(option(O));
    expect(pressed()).toEqual([]);
    expect(next().disabled).toBe(false);
  });

  it("an invalid saved combination shows nothing selected; Next stays enabled (field is optional)", () => {
    render(<Harness initial={`${A} + ${S}`} />);
    expect(pressed()).toEqual([]);
    expect(next().disabled).toBe(false);
  });

  it("a saved {2,3} reloads as both selected", () => {
    render(<Harness initial={`${S} + ${O}`} />);
    expect(pressed()).toEqual([S, O]);
    expect(next().disabled).toBe(false);
  });
});

describe("OnboardingStep2 card text", () => {
  it("does not truncate card titles or descriptions", () => {
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    for (const id of ["linkedin-card-title", "resume-card-title"]) {
      const title = document.getElementById(id)!;
      const desc = title.nextElementSibling!;
      expect(title.className).not.toContain("truncate");
      expect(desc.className).not.toContain("truncate");
      if (id === "linkedin-card-title") {
        expect(desc.textContent).toBe("e.g. https://www.linkedin.com/in/yourname");
      }
    }
  });
});

describe("Step 2 phone copy: no example helper or LinkedIn-PDF instruction", () => {
  it("drops the e.g. line and Save-to-PDF directive but keeps labels, format/size guidance and formats", () => {
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    const linkedinCard = screen.getByTestId("card-linkedin-mobile");
    const resumeCard = screen.getByTestId("card-resume-mobile");
    expect(linkedinCard.textContent).not.toMatch(/e\.g\./);
    expect(resumeCard.textContent).not.toMatch(/Save to PDF|LinkedIn PDF|LinkedIn profile instead/);
    expect(screen.queryByTestId("resume-linkedin-hint-mobile")).toBeNull();
    expect(document.getElementById("resume-card-title-mobile")?.textContent?.trim()).toBe("Upload CV/resume");
    expect(resumeCard.textContent).toContain("PDF or DOCX, up to 5 MB. Stored privately.");
    // Accessible names and accepted formats are unchanged.
    const url = screen.getByLabelText("LinkedIn profile URL (mobile)") as HTMLInputElement;
    expect(screen.getByLabelText("Upload resume file (PDF or DOCX) (mobile)").getAttribute("accept")).toBe(
      ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    );
    // The short placeholder is itself a value the existing validator accepts.
    expect(validateAndNormalizeLinkedInUrl(url.placeholder).valid).toBe(true);
  });
});

describe("Two-pane JobFunctionBottomSheet: navigation, search, selection and focus return", () => {
  it("renders desktop two-pane layout, allows category navigation and role toggling", () => {
    const onToggle = vi.fn();
    render(
      <JobFunctionBottomSheet
        isOpen={true}
        onClose={() => {}}
        selectedRoles={["Frontend Developer"]}
        onToggleRole={onToggle}
      />
    );

    // Left pane has categories
    expect(screen.getByTestId("category-nav-consulting")).toBeTruthy();
    expect(screen.getByTestId("category-nav-marketing")).toBeTruthy();

    // Default category Software/Internet/AI shows roles on the right
    expect(screen.getByText("Software Engineering")).toBeTruthy();
    const roleChip = screen.getByRole("button", { name: /Backend Engineer/ });
    expect(roleChip).toBeTruthy();

    // Tapping a role triggers toggle
    fireEvent.click(roleChip);
    expect(onToggle).toHaveBeenCalledWith("Backend Engineer");

    // Switching category to Consulting updates right pane
    fireEvent.click(screen.getByTestId("category-nav-consulting"));
    expect(screen.getByText("Strategy & Management")).toBeTruthy();
  });

  it("expands mobile categories inline as an accordion and keeps selections across collapse", () => {
    const onToggleRole = vi.fn();
    const { rerender } = render(
      <JobFunctionBottomSheet isOpen={true} onClose={() => {}} selectedRoles={[]} onToggleRole={onToggleRole} />
    );

    const consulting = screen.getByTestId("mobile-cat-consulting");
    expect(consulting.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById("mobile-cat-panel-consulting")).toBeNull();

    // Expand in place: no drill-down screen, other category rows stay rendered.
    fireEvent.click(consulting);
    expect(consulting.getAttribute("aria-expanded")).toBe("true");
    expect(consulting.getAttribute("aria-controls")).toBe("mobile-cat-panel-consulting");
    const panel = document.getElementById("mobile-cat-panel-consulting")!;
    expect(panel.textContent).toContain("Strategy & Management");
    expect(screen.queryByText("Back to categories")).toBeNull();
    expect(screen.getByTestId("mobile-cat-software-internet-ai")).toBeTruthy();

    // Select a child role inline.
    const role = Array.from(panel.querySelectorAll("button")).find((b) => b.textContent === "Management Consultant")!;
    fireEvent.click(role);
    expect(onToggleRole).toHaveBeenCalledWith("Management Consultant");

    // A second category can be open at the same time.
    fireEvent.click(screen.getByTestId("mobile-cat-software-internet-ai"));
    expect(document.getElementById("mobile-cat-panel-software-internet-ai")).not.toBeNull();
    expect(document.getElementById("mobile-cat-panel-consulting")).not.toBeNull();

    // Collapse/re-expand keeps the parent-owned selection (count badge + pressed chip).
    rerender(
      <JobFunctionBottomSheet
        isOpen={true}
        onClose={() => {}}
        selectedRoles={["Management Consultant"]}
        onToggleRole={onToggleRole}
      />
    );
    fireEvent.click(consulting);
    expect(consulting.getAttribute("aria-expanded")).toBe("false");
    expect(consulting.textContent).toContain("1 selected");
    fireEvent.click(consulting);
    const reopened = document.getElementById("mobile-cat-panel-consulting")!;
    const chip = Array.from(reopened.querySelectorAll("button")).find((b) => b.textContent === "Management Consultant")!;
    expect(chip.getAttribute("aria-pressed")).toBe("true");
  });

  it("searches across all taxonomy groups and allows clearing", () => {
    render(
      <JobFunctionBottomSheet
        isOpen={true}
        onClose={() => {}}
        selectedRoles={[]}
        onToggleRole={() => {}}
      />
    );

    const searchInput = screen.getByLabelText("Search job roles");
    fireEvent.change(searchInput, { target: { value: "Full-Stack" } });

    // Finds matching role from Software Engineering
    expect(screen.getByText("Full-Stack Developer")).toBeTruthy();

    // Clear search
    const clearBtn = screen.getByLabelText("Clear search query");
    fireEvent.click(clearBtn);
    expect((searchInput as HTMLInputElement).value).toBe("");
  });

  it("returns focus to opener element when modal closes", async () => {
    const opener = document.createElement("button");
    opener.setAttribute("id", "opener-btn");
    document.body.appendChild(opener);
    opener.focus();

    const onClose = vi.fn();
    render(
      <JobFunctionBottomSheet
        isOpen={true}
        onClose={onClose}
        selectedRoles={[]}
        onToggleRole={() => {}}
        openerElement={opener}
      />
    );

    const doneBtn = screen.getByRole("button", { name: "Done" });
    fireEvent.click(doneBtn);
    expect(onClose).toHaveBeenCalled();

    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
    document.body.removeChild(opener);
  });
});

describe("OnboardingStep2 flag ON/OFF behavior", () => {
  it("when flag is OFF, shows Coming soon cards, no file input, skip-only CTA", () => {
    isStep2Enabled = false;
    const onFinish = vi.fn();
    render(<OnboardingStep2 onBack={() => {}} onFinish={onFinish} isSaving={false} authToken="t" />);

    expect(screen.queryByTestId("input-resume-file")).toBeNull();
    expect(screen.queryByTestId("input-linkedin-url")).toBeNull();
    // 2 placeholder cards (LinkedIn, Resume) rendered once per breakpoint tree (desktop + mobile/tablet) = 4.
    expect(screen.getAllByText("Coming soon")).toHaveLength(4);

    const finishBtn = screen.getByTestId("btn-onboarding-finish");
    expect(finishBtn.textContent).toBe("Skip for now & Continue to Jobs");
    fireEvent.click(finishBtn);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("when flag is ON, shows upload dropzone and LinkedIn URL form", () => {
    isStep2Enabled = true;
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);

    expect(screen.getByTestId("card-resume")).toBeTruthy();
    expect(screen.getByTestId("card-linkedin")).toBeTruthy();
    expect(screen.getByTestId("resume-dropzone")).toBeTruthy();
    expect(screen.getByTestId("input-linkedin-url")).toBeTruthy();
  });
});

describe("Step 2 resume is required", () => {
  it("does not let the reader past without a resume, and says why", () => {
    const onFinish = vi.fn();
    render(<OnboardingStep2 onBack={() => {}} onFinish={onFinish} isSaving={false} authToken="t" />);

    // LinkedIn is still optional: its per-card skip stays.
    fireEvent.click(screen.getByTestId("skip-linkedin"));
    expect(screen.getAllByText("Skipped")).toHaveLength(1);

    // The resume card has no skip control at all; it reads as required.
    expect(screen.queryByTestId("skip-resume")).toBeNull();
    expect(screen.getAllByText("Required").length).toBeGreaterThan(0);

    // The action says what it needs, and pressing it explains why instead of finishing.
    const finishBtn = screen.getByTestId("btn-onboarding-finish");
    expect(finishBtn.textContent).toBe("Add your resume to continue");
    fireEvent.click(finishBtn);
    expect(onFinish).not.toHaveBeenCalled();
    const dialog = screen.getByTestId("resume-required");
    expect(dialog.textContent).toContain("Add your resume to continue");
    expect(dialog.textContent).toContain("built from your resume");

    // There is no way past it: "Not now" only returns to the step.
    expect(screen.queryByText(/skip anyway/i)).toBeNull();
    fireEvent.click(screen.getByTestId("resume-required-back"));
    expect(screen.queryByTestId("resume-required")).toBeNull();
    expect(onFinish).not.toHaveBeenCalled();

    // Pressing it again still refuses, and "Upload resume" opens the picker rather than finishing.
    fireEvent.click(finishBtn);
    fireEvent.click(screen.getByTestId("resume-required-upload"));
    expect(onFinish).not.toHaveBeenCalled();
  });
});

describe("Step 1 phone: compact edit-mode intro and role row", () => {
  it("edit mode shows one intro line with the Edit mode tag folded in", () => {
    const { container } = render(<OnboardingStep1 {...step1Props} roles={["Software Engineer"]} isEditMode />);
    const mobile = container.querySelector(".lg\\:hidden")!;
    const intro = mobile.querySelector("p")!;
    expect(intro.textContent).toBe("Edit modeUpdate your job preferences.");
    expect(intro.querySelector("span")?.textContent).toBe("Edit mode");
  });

  it("first-run intro keeps the step question", () => {
    const { container } = render(<OnboardingStep1 {...step1Props} />);
    expect(container.querySelector(".lg\\:hidden p")?.textContent).toBe("What type of role are you looking for?");
  });

  it("'Add more roles' sits in the chip row and still opens the chooser", () => {
    const { container } = render(<OnboardingStep1 {...step1Props} roles={["Software Engineer", "Data Analyst"]} />);
    const mobile = container.querySelector(".lg\\:hidden")!;
    const add = Array.from(mobile.querySelectorAll("button")).find((b) => b.textContent === "Add more roles")!;
    expect(add.parentElement?.textContent).toContain("Software Engineer");
    fireEvent.click(add);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("Step 2 phone: saved LinkedIn status is announced, not an extra visible line", () => {
  it("renders the Saved status as screen-reader-only", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ linkedinUrl: "https://www.linkedin.com/in/x-y" }), { status: 200 })));
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    fireEvent.change(screen.getByTestId("input-linkedin-url-mobile"), { target: { value: "https://www.linkedin.com/in/x-y" } });
    fireEvent.click(screen.getByTestId("btn-save-linkedin-mobile"));
    await waitFor(() => expect(screen.getByTestId("btn-save-linkedin-mobile").textContent).toBe("Update your LinkedIn URL"));
    const saved = Array.from(screen.getByTestId("card-linkedin-mobile").querySelectorAll('[role="status"]')).find((n) => n.textContent === "Saved")!;
    expect(saved.className).toContain("sr-only");
    vi.unstubAllGlobals();
  });
});

describe("Onboarding phone: no Copilot persona; step 2 Profile layout", () => {
  const URL_IN = "https://www.linkedin.com/in/test-user";
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn(async (url: string) =>
      url === "/api/onboarding/linkedin"
        ? new Response(JSON.stringify({ linkedinUrl: URL_IN }), { status: 200 })
        : new Response(JSON.stringify({ fileName: "cv.pdf", parse: null }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("neither step shows the Copilot persona; step 1 keeps its question", () => {
    const one = render(<OnboardingStep1 {...step1Props} />);
    expect(one.container.textContent).not.toMatch(/Copilot/);
    expect(screen.getAllByText("What type of role are you looking for?").length).toBeGreaterThan(0);
    one.unmount();
    const two = render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    expect(two.container.textContent).not.toMatch(/Copilot/);
  });

  it("has a Profile header whose back control returns to step 1", () => {
    const onBack = vi.fn();
    render(<OnboardingStep2 onBack={onBack} onFinish={() => {}} isSaving={false} authToken="t" />);
    expect(screen.getByRole("heading", { name: "Profile" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("btn-step2-back-mobile"));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("LinkedIn card: check mark only for a valid URL; Save then Update label; help link toggles", async () => {
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    const input = screen.getByTestId("input-linkedin-url-mobile");
    const btn = screen.getByTestId("btn-save-linkedin-mobile");
    expect(btn.textContent).toBe("Save LinkedIn URL");
    fireEvent.change(input, { target: { value: "not a url" } });
    expect(screen.queryByTestId("linkedin-valid-check-mobile")).toBeNull();
    fireEvent.change(input, { target: { value: URL_IN } });
    expect(screen.getByTestId("linkedin-valid-check-mobile")).toBeTruthy();
    fireEvent.click(btn);
    await waitFor(() => expect(btn.textContent).toBe("Update your LinkedIn URL"));
    expect(fetchMock).toHaveBeenCalledWith("/api/onboarding/linkedin", expect.anything());

    const help = screen.getByTestId("btn-linkedin-help-mobile");
    expect(help.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(help);
    expect(help.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById("linkedin-help-mobile")).not.toBeNull();
  });

  it("resume card: upload shows file name, saved badge, CM format/size copy, View and Download of the local file", async () => {
    const onResumeFileSaved = vi.fn();
    const createObjectURL = vi.fn(() => "blob:cv");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    const view = render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" onResumeFileSaved={onResumeFileSaved} />);

    const card = screen.getByTestId("card-resume-mobile");
    expect(card.textContent).toContain("PDF or DOCX, up to 5 MB. Stored privately.");
    expect(screen.queryByTestId("btn-resume-view-mobile")).toBeNull();

    const file = new File(["%PDF-1.4"], "cv.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByTestId("input-resume-file-mobile"), { target: { files: [file] } });
    await waitFor(() => expect(document.getElementById("resume-card-title-mobile")?.textContent).toBe("cv.pdf"));
    expect(screen.getByTestId("resume-saved-badge-mobile")).toBeTruthy();
    expect(onResumeFileSaved).toHaveBeenCalledWith(file);

    expect(createObjectURL).toHaveBeenCalledWith(file);
    const viewLink = await screen.findByTestId("btn-resume-view-mobile");
    expect(viewLink.getAttribute("href")).toBe("blob:cv");
    expect(viewLink.getAttribute("target")).toBe("_blank");
    const downloadLink = screen.getByTestId("btn-resume-download-mobile");
    expect(downloadLink.getAttribute("href")).toBe("blob:cv");
    expect(downloadLink.getAttribute("download")).toBe("cv.pdf");
    // Only the upload request went to the server; View/Download are local.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The object URL is released when the step unmounts.
    view.unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:cv");
  });

  it("keeps the existing 5 MB limit and its message", async () => {
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    const big = new File(["x"], "big.pdf", { type: "application/pdf" });
    Object.defineProperty(big, "size", { value: 5 * 1024 * 1024 + 1 });
    fireEvent.change(screen.getByTestId("input-resume-file-mobile"), { target: { files: [big] } });
    expect((await screen.findByTestId("resume-error-mobile")).textContent).toContain("Resume must be 5 MB or smaller.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Back keeps the uploaded file so View/Download stay available", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:kept"), revokeObjectURL: vi.fn() }));
    const file = new File(["%PDF-1.4"], "cv.pdf", { type: "application/pdf" });
    render(
      <OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" initialResumeName="cv.pdf" initialResumeFile={file} />
    );
    expect((await screen.findByTestId("btn-resume-view-mobile")).getAttribute("href")).toBe("blob:kept");
    expect(screen.getByTestId("btn-resume-download-mobile")).toBeTruthy();
  });
});

describe("Step2 pending writes never finish early", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("waits for an outstanding LinkedIn save and preserves the saved result", async () => {
    let resolve!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(r => { resolve = r; })));
    const finish = vi.fn(), saved = vi.fn();
    render(<OnboardingStep2 onBack={() => {}} onFinish={finish} isSaving={false} authToken="t" onLinkedinSaved={saved} />);
    fireEvent.change(screen.getByTestId("input-linkedin-url-mobile"), { target: { value: "https://linkedin.com/in/fixture" } });
    fireEvent.click(screen.getByTestId("btn-save-linkedin-mobile"));
    const btn = screen.getByTestId("btn-onboarding-finish-mobile");
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(btn); expect(finish).not.toHaveBeenCalled();
    resolve(new Response(JSON.stringify({ linkedinUrl: "https://linkedin.com/in/fixture" }), { status: 200 }));
    await waitFor(() => expect((btn as HTMLButtonElement).disabled).toBe(false));
    expect(saved).toHaveBeenCalledTimes(1);
    // The pending write settles, but the step still will not finish without a resume.
    fireEvent.click(btn); expect(finish).not.toHaveBeenCalled();
    expect(screen.getByTestId("resume-required")).toBeTruthy();
  });
});

describe("Step 2 phone: one bottom-right 'Skip for now' for LinkedIn and CV", () => {
  const URL_IN = "https://www.linkedin.com/in/test-user";
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ linkedinUrl: URL_IN }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const finishBtn = () => screen.getByTestId("btn-onboarding-finish-mobile");
  const saveLinkedIn = async () => {
    fireEvent.change(screen.getByTestId("input-linkedin-url-mobile"), { target: { value: URL_IN } });
    fireEvent.click(screen.getByTestId("btn-save-linkedin-mobile"));
    // The resume is what unlocks the step, so a saved LinkedIn is waited for on its own marker.
    await waitFor(() => expect(screen.getByTestId("btn-save-linkedin-mobile").textContent).toBe("Update your LinkedIn URL"));
  };

  it("both empty: no per-card skip controls, and the action asks for the resume instead of finishing", () => {
    const onFinish = vi.fn();
    render(<OnboardingStep2 onBack={() => {}} onFinish={onFinish} isSaving={false} authToken="t" />);
    expect(screen.queryByTestId("skip-linkedin-mobile")).toBeNull();
    expect(screen.queryByTestId("skip-resume-mobile")).toBeNull();
    // The upload controls stay visible on the phone: the resume is required, LinkedIn is optional.
    expect(screen.getByTestId("input-linkedin-url-mobile")).toBeTruthy();
    expect(screen.getByTestId("resume-dropzone-mobile")).toBeTruthy();
    expect(finishBtn().textContent).toBe("Add resume to continue");
    fireEvent.click(finishBtn());
    // Resume is required (owner, 14 Dec), so nothing finishes and nothing is sent.
    expect(onFinish).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("resume-required")).toBeTruthy();
  });

  it("one field filled: saving LinkedIn still works, but the resume is still required to finish", async () => {
    const onFinish = vi.fn();
    const onLinkedinSaved = vi.fn();
    render(
      <OnboardingStep2 onBack={() => {}} onFinish={onFinish} isSaving={false} authToken="t" onLinkedinSaved={onLinkedinSaved} />
    );
    await saveLinkedIn();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/onboarding/linkedin");
    expect(onLinkedinSaved).toHaveBeenCalledWith(URL_IN);
    expect(finishBtn().textContent).toBe("Add resume to continue");
    fireEvent.click(finishBtn());
    expect(onFinish).not.toHaveBeenCalled();
    expect(screen.getByTestId("resume-required")).toBeTruthy();
  });

  it("typed but unsaved LinkedIn is not treated as saved: the action still asks for the resume", () => {
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    fireEvent.change(screen.getByTestId("input-linkedin-url-mobile"), { target: { value: URL_IN } });
    expect(finishBtn().textContent).toBe("Add resume to continue");
  });

  it("both filled: saved CV plus saved LinkedIn shows Finish and both stay marked saved", async () => {
    const onFinish = vi.fn();
    render(
      <OnboardingStep2 onBack={() => {}} onFinish={onFinish} isSaving={false} authToken="t" initialResumeName="cv.pdf" />
    );
    expect(finishBtn().textContent).toBe("Finish");
    await saveLinkedIn();
    expect(screen.getAllByText("Saved").length).toBeGreaterThanOrEqual(2);
    fireEvent.click(finishBtn());
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("Back then Next keeps the saved LinkedIn URL and CV (page re-passes them on remount)", async () => {
    let savedUrl: string | null = null;
    const first = render(
      <OnboardingStep2
        onBack={() => {}}
        onFinish={() => {}}
        isSaving={false}
        authToken="t"
        initialResumeName="cv.pdf"
        onLinkedinSaved={(u) => (savedUrl = u)}
      />
    );
    await saveLinkedIn();
    first.unmount(); // Back to step 1 unmounts step 2 on the real page
    render(
      <OnboardingStep2
        onBack={() => {}}
        onFinish={() => {}}
        isSaving={false}
        authToken="t"
        initialResumeName="cv.pdf"
        initialLinkedinUrl={savedUrl}
      />
    );
    expect((screen.getByTestId("input-linkedin-url-mobile") as HTMLInputElement).value).toBe(URL_IN);
    expect(finishBtn().textContent).toBe("Finish");
    expect(screen.getAllByText("cv.pdf").length).toBeGreaterThan(0);
  });
});

describe("Duplicate Clicks Prevention", () => {
  it("does not trigger onFinish when isSaving is true", () => {
    const onFinish = vi.fn();
    render(<OnboardingStep2 onBack={() => {}} onFinish={onFinish} isSaving={true} authToken="t" />);

    const finishBtn = screen.getByTestId("btn-onboarding-finish");
    expect(finishBtn.textContent).toBe("Saving...");
    expect((finishBtn as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(finishBtn);
    expect(onFinish).not.toHaveBeenCalled();
  });
});

describe("First-Run Marker and Edit Mode Isolation", () => {
  const userId = "test-user-123";

  it("publishes account-scoped marker on successful first-run", () => {
    expect(hasFirstJobsMarker(userId)).toBe(false);
    setFirstJobsMarker(userId);
    expect(hasFirstJobsMarker(userId)).toBe(true);
    expect(localStorage.getItem(getFirstJobsMarkerKey(userId))).toBe("true");
    expect(sessionStorage.getItem(getFirstJobsMarkerKey(userId))).toBe("true");

    // Scoped to specific userId, does not contaminate other accounts
    expect(hasFirstJobsMarker("other-user-456")).toBe(false);

    clearFirstJobsMarker(userId);
    expect(hasFirstJobsMarker(userId)).toBe(false);
  });
});

describe("Step 2 Parse Summary States: parsed, failed, and unavailable", () => {
  it("renders parsed summary with job title, skills count, and experience", () => {
    render(
      <OnboardingStep2
        onBack={() => {}}
        onFinish={() => {}}
        isSaving={false}
        authToken="t"
        initialResumeName="MyResume.pdf"
        initialResumeParse={{
          status: "parsed",
          source: "rules",
          jobTitle: "Frontend Architect",
          skillsCount: 5,
          yearsOfExperience: 7,
        }}
      />
    );

    const parseStatus = screen.getByTestId("resume-parse-status");
    expect(parseStatus.getAttribute("data-status")).toBe("parsed");
    expect(parseStatus.textContent).toContain("Frontend Architect");
    expect(parseStatus.textContent).toContain("5 skills");
    expect(parseStatus.textContent).toContain("7 yrs experience");

    const finishBtn = screen.getByTestId("btn-onboarding-finish");
    expect(finishBtn.textContent).toBe("Continue to Jobs");
  });

  it("renders failed summary explaining the scanned image and asking for a readable file", () => {
    render(
      <OnboardingStep2
        onBack={() => {}}
        onFinish={() => {}}
        isSaving={false}
        authToken="t"
        initialResumeName="scan.pdf"
        initialResumeParse={{
          status: "failed",
          reason: "scanned_pdf",
        }}
      />
    );

    const parseStatus = screen.getByTestId("resume-parse-status");
    expect(parseStatus.getAttribute("data-status")).toBe("failed");
    expect(parseStatus.textContent).toMatch(/scanned image/);
    // A file we could not read cannot carry this reader on any more: the resume is what the feed scores, so the
    // sentence asks for a readable file instead of promising a continue that the step no longer offers.
    expect(parseStatus.textContent).toMatch(/Upload a PDF or DOCX we can read/);
    expect(screen.getByTestId("resume-unreadable")).toBeTruthy();
    expect(screen.queryByTestId("resume-success")).toBeNull();

    const finishBtn = screen.getByTestId("btn-onboarding-finish");
    expect(finishBtn.textContent).toBe("Upload a readable resume");
  });

  it("says out loud when a stored resume could not be read for ranking", () => {
    render(
      <OnboardingStep2
        onBack={() => {}}
        onFinish={() => {}}
        isSaving={false}
        authToken="t"
        initialResumeName="cv.docx"
        initialResumeParse={{
          status: "unavailable",
          reason: "not_stored",
        }}
      />
    );

    const parseStatus = screen.getByTestId("resume-parse-status");
    expect(parseStatus.getAttribute("data-status")).toBe("unavailable");
    expect(parseStatus.textContent).toMatch(/couldn't save what we read/);
    expect(screen.getByTestId("resume-success").textContent).toContain("Resume saved");
    expect(screen.getAllByText("cv.docx").length).toBeGreaterThan(0);
    const finishBtn = screen.getByTestId("btn-onboarding-finish");
    expect(finishBtn.textContent).toBe("Continue to Jobs");
  });
});

describe("OnboardingStep1 in Edit Mode", () => {
  it("prefills existing values and allows clicking Next", () => {
    const onNext = vi.fn();
    render(
      <OnboardingStep1
        {...step1Props}
        roles={["Backend Engineer"]}
        employmentTypes={["Full-time", "Contract"]}
        country="United States"
        workAuth="authorized"
        openToRemote={true}
        onNext={onNext}
      />
    );

    // Selected role shown in summary chip (once per breakpoint tree: desktop + mobile/tablet)
    expect(screen.getAllByText("Backend Engineer").length).toBeGreaterThan(0);

    // Checkboxes checked
    for (const fullTimeBtn of screen.getAllByRole("button", { name: "Full-time" })) {
      expect(fullTimeBtn.getAttribute("aria-pressed")).toBe("true");
    }

    for (const contractBtn of screen.getAllByRole("button", { name: "Contract" })) {
      expect(contractBtn.getAttribute("aria-pressed")).toBe("true");
    }

    // Location shown
    expect(screen.getAllByText("United States").length).toBeGreaterThan(0);

    // Work auth selected
    for (const workAuthBtn of screen.getAllByRole("button", { name: /I am authorized to work without sponsorship/ })) {
      expect(workAuthBtn.getAttribute("aria-pressed")).toBe("true");
    }

    // Next button enabled
    const nextBtn = screen.getByTestId("btn-onboarding-step1-next");
    expect((nextBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(nextBtn);
    expect(onNext).toHaveBeenCalledTimes(1);
  });
});

describe("Step 2 phone behaviour (items 10/11): uploads, validation, double submit, Back, flags", () => {
  const URL_IN = "https://www.linkedin.com/in/fixture-user";
  const pdf = (name = "fixture-cv.pdf") => new File(["%PDF-1.4 FIXTURE"], name, { type: "application/pdf" });
  const finish = () => screen.getByTestId("btn-onboarding-finish-mobile") as HTMLButtonElement;
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };
  let fetchMock: ReturnType<typeof vi.fn>;
  afterEach(() => vi.unstubAllGlobals());

  it("heading reads Upload CV/resume; the URL field has its own accessible label; format/size/privacy guidance stays", () => {
    vi.stubGlobal("fetch", (fetchMock = vi.fn()));
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    expect(screen.getByRole("heading", { name: "Upload CV/resume" })).toBeTruthy();
    const url = screen.getByRole("textbox", { name: "LinkedIn profile URL (mobile)" });
    expect(url.closest("[data-testid=card-linkedin-mobile]")).toBeTruthy();
    const card = screen.getByTestId("card-resume-mobile");
    expect(card.textContent).toContain("PDF or DOCX, up to 5 MB. Stored privately.");
    expect(card.textContent).not.toMatch(/Save to PDF|LinkedIn PDF|e\.g\./);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("upload pending: the button and Skip/Finish lock, so an unfinished upload is never reported as saved or skipped past", async () => {
    const d = deferred<Response>();
    vi.stubGlobal("fetch", (fetchMock = vi.fn(() => d.promise)));
    const onFinish = vi.fn();
    render(<OnboardingStep2 onBack={() => {}} onFinish={onFinish} isSaving={false} authToken="t" />);
    fireEvent.change(screen.getByTestId("input-resume-file-mobile"), { target: { files: [pdf()] } });
    await waitFor(() => expect(screen.getByTestId("resume-dropzone-mobile").textContent).toContain("Uploading and reading"));
    expect((screen.getByTestId("resume-dropzone-mobile") as HTMLButtonElement).disabled).toBe(true);
    expect(finish().disabled).toBe(true);
    expect((screen.getByTestId("btn-step2-back-mobile") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(finish());
    expect(onFinish).not.toHaveBeenCalled();
    expect(screen.queryByTestId("resume-success-mobile")).toBeNull();
    await act(async () => d.resolve(new Response(JSON.stringify({ fileName: "fixture-cv.pdf", parse: null }), { status: 200 })));
    await waitFor(() => expect(screen.getByTestId("resume-success-mobile")).toBeTruthy());
    expect(finish().disabled).toBe(false);
    expect(finish().textContent).toBe("Finish");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("upload failure: error shown, nothing marked saved, and the resume is still required", async () => {
    vi.stubGlobal("fetch", (fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "Upload failed (FIXTURE)." }), { status: 500 }))));
    const onFinish = vi.fn();
    const onResumeSaved = vi.fn();
    render(<OnboardingStep2 onBack={() => {}} onFinish={onFinish} isSaving={false} authToken="t" onResumeSaved={onResumeSaved} />);
    fireEvent.change(screen.getByTestId("input-resume-file-mobile"), { target: { files: [pdf()] } });
    expect((await screen.findByTestId("resume-error-mobile")).textContent).toContain("Upload failed (FIXTURE).");
    expect(screen.queryByTestId("resume-success-mobile")).toBeNull();
    expect(screen.queryByTestId("resume-saved-badge-mobile")).toBeNull();
    expect(onResumeSaved).not.toHaveBeenCalled();
    expect(finish().textContent).toBe("Add resume to continue");
    fireEvent.click(finish());
    // A failed upload leaves the requirement standing: the dialog explains it and nothing finishes.
    expect(screen.getByTestId("resume-required")).toBeTruthy();
    expect(onFinish).not.toHaveBeenCalled();
  });

  it.each([
    ["wrong type", () => new File(["x"], "fixture.txt", { type: "text/plain" }), "Please upload a PDF or DOCX file."],
    ["empty file", () => new File([], "empty.pdf", { type: "application/pdf" }), "That file is empty."],
  ])("invalid file (%s) is rejected locally with no request", async (_n, file, message) => {
    vi.stubGlobal("fetch", (fetchMock = vi.fn()));
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    fireEvent.change(screen.getByTestId("input-resume-file-mobile"), { target: { files: [file()] } });
    // A file the picker says is empty is only called empty once the page has waited for bytes that never come.
    expect((await screen.findByTestId("resume-error-mobile", undefined, { timeout: 5000 })).textContent).toContain(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Live defect, 16 Dec: on the config where the picker stages a file in two steps, the change event hands over an
  // empty placeholder and the bytes arrive a moment later. The page decided "empty" from the first synchronous read
  // and returned before any request, so a reader with a good file was told it was empty and nothing was uploaded.
  const setInputFiles = (input: HTMLInputElement, files: File[]) => {
    Object.defineProperty(input, "files", { value: files, configurable: true, writable: true });
  };

  it("a pick whose bytes land after the change event is uploaded, not reported as empty", async () => {
    vi.stubGlobal(
      "fetch",
      (fetchMock = vi.fn(async () => new Response(JSON.stringify({ fileName: "late.pdf", parse: null }), { status: 200 })))
    );
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    const input = screen.getByTestId("input-resume-file-mobile") as HTMLInputElement;
    const late = pdf("late.pdf");
    const placeholder = new File([], "late.pdf", { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [placeholder] } });
    // The browser replaces the placeholder with the materialised file a moment later, with no second change event.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 150));
      setInputFiles(input, [late]);
    });

    await waitFor(() => expect(screen.getByTestId("resume-success-mobile")).toBeTruthy());
    expect(screen.queryByText("That file is empty.")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = (fetchMock.mock.calls[0][1] as RequestInit).body as FormData;
    expect((body.get("file") as File).size).toBe(late.size);
  });

  it("a change event that arrives with no file yet still uploads once the picker fills the input", async () => {
    vi.stubGlobal(
      "fetch",
      (fetchMock = vi.fn(async () => new Response(JSON.stringify({ fileName: "filled.pdf", parse: null }), { status: 200 })))
    );
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    const input = screen.getByTestId("input-resume-file-mobile") as HTMLInputElement;
    const filled = pdf("filled.pdf");
    fireEvent.change(input, { target: { files: [] } });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 150));
      setInputFiles(input, [filled]);
    });

    await waitFor(() => expect(screen.getByTestId("resume-success-mobile")).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = (fetchMock.mock.calls[0][1] as RequestInit).body as FormData;
    expect((body.get("file") as File).size).toBe(filled.size);
  });

  it("a file that reports a size but yields no bytes says it could not be read, not that it is empty", async () => {
    vi.stubGlobal("fetch", (fetchMock = vi.fn()));
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    const unreadable = pdf("unreadable.pdf");
    Object.defineProperty(unreadable, "arrayBuffer", { value: async () => new ArrayBuffer(0) });
    fireEvent.change(screen.getByTestId("input-resume-file-mobile"), { target: { files: [unreadable] } });

    const error = await screen.findByTestId("resume-error-mobile", undefined, { timeout: 5000 });
    expect(error.textContent).toContain("couldn't read that file");
    expect(error.textContent).not.toContain("empty");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a newer upload wins: the stale earlier response is never applied", async () => {
    const first = deferred<Response>();
    const second = deferred<Response>();
    vi.stubGlobal("fetch", (fetchMock = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)));
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    fireEvent.change(screen.getByTestId("input-resume-file-mobile"), { target: { files: [pdf("old.pdf")] } });
    // The first pick is in flight before the second one arrives, so both requests really do race.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // A drop is still delivered while the button is busy, so a second upload can race the first.
    fireEvent.drop(screen.getByTestId("resume-dropzone-mobile"), { dataTransfer: { files: [pdf("new.pdf")] } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await act(async () => second.resolve(new Response(JSON.stringify({ fileName: "new.pdf" }), { status: 200 })));
    await act(async () => first.resolve(new Response(JSON.stringify({ fileName: "old.pdf" }), { status: 200 })));
    await waitFor(() => expect(document.getElementById("resume-card-title-mobile")?.textContent).toBe("new.pdf"));
  });

  it("invalid LinkedIn URL: inline error, no request; a valid one saves once even on a double submit", async () => {
    const d = deferred<Response>();
    vi.stubGlobal("fetch", (fetchMock = vi.fn(() => d.promise)));
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    const input = screen.getByTestId("input-linkedin-url-mobile");
    const save = screen.getByTestId("btn-save-linkedin-mobile") as HTMLButtonElement;
    fireEvent.change(input, { target: { value: "https://www.linkedin.com/company/fixture" } });
    fireEvent.click(save);
    expect(screen.getByTestId("linkedin-error-mobile").textContent).toMatch(/personal LinkedIn profile/);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: URL_IN } });
    fireEvent.click(save);
    fireEvent.click(save);
    fireEvent.submit(save.closest("form")!);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => d.resolve(new Response(JSON.stringify({ linkedinUrl: URL_IN }), { status: 200 })));
    // Saved LinkedIn does not unlock the step: the resume is what it is waiting for.
    await waitFor(() => expect(finish().textContent).toBe("Add resume to continue"));
  });

  it("LinkedIn save failure keeps the typed URL and shows the error", async () => {
    vi.stubGlobal("fetch", (fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "Could not save (FIXTURE)." }), { status: 500 }))));
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    fireEvent.change(screen.getByTestId("input-linkedin-url-mobile"), { target: { value: URL_IN } });
    fireEvent.click(screen.getByTestId("btn-save-linkedin-mobile"));
    expect((await screen.findByTestId("linkedin-error-mobile")).textContent).toContain("Could not save (FIXTURE).");
    expect((screen.getByTestId("input-linkedin-url-mobile") as HTMLInputElement).value).toBe(URL_IN);
    expect(finish().textContent).toBe("Add resume to continue");
  });

  it("Back keeps a typed but unsaved LinkedIn URL (the page re-passes the draft on remount)", () => {
    vi.stubGlobal("fetch", (fetchMock = vi.fn()));
    let draft: string | null = null;
    const first = render(
      <OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" onLinkedinDraftChange={(v) => (draft = v)} />
    );
    fireEvent.change(screen.getByTestId("input-linkedin-url-mobile"), { target: { value: URL_IN } });
    fireEvent.click(screen.getByTestId("btn-step2-back-mobile"));
    first.unmount();
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" linkedinDraft={draft} />);
    expect((screen.getByTestId("input-linkedin-url-mobile") as HTMLInputElement).value).toBe(URL_IN);
    // Still unsaved: it is not reported as saved and nothing was sent.
    expect(finish().textContent).toBe("Add resume to continue");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a draft that differs from the saved URL is shown but not marked saved", () => {
    vi.stubGlobal("fetch", (fetchMock = vi.fn()));
    render(
      <OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" initialLinkedinUrl={URL_IN} linkedinDraft={URL_IN + "-edited"} />
    );
    expect((screen.getByTestId("input-linkedin-url-mobile") as HTMLInputElement).value).toBe(URL_IN + "-edited");
    expect(finish().textContent).toBe("Add resume to continue");
    expect((screen.getByTestId("btn-save-linkedin-mobile") as HTMLButtonElement).textContent).toBe("Update your LinkedIn URL");
  });

  it("skipping with saved data never discards it: Finish hands control to the page, which keeps the saved values", () => {
    vi.stubGlobal("fetch", (fetchMock = vi.fn()));
    const onFinish = vi.fn();
    render(
      <OnboardingStep2 onBack={() => {}} onFinish={onFinish} isSaving={false} authToken="t" initialResumeName="kept.pdf" initialLinkedinUrl={URL_IN} />
    );
    expect(finish().textContent).toBe("Finish");
    fireEvent.click(finish());
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getAllByText("kept.pdf").length).toBeGreaterThan(0);
  });

  it("flag OFF: no inputs, one Skip for now, zero requests", () => {
    isStep2Enabled = false;
    vi.stubGlobal("fetch", (fetchMock = vi.fn()));
    const onFinish = vi.fn();
    render(<OnboardingStep2 onBack={() => {}} onFinish={onFinish} isSaving={false} authToken="t" />);
    expect(screen.queryByTestId("input-linkedin-url-mobile")).toBeNull();
    expect(screen.queryByTestId("input-resume-file-mobile")).toBeNull();
    expect(finish().textContent).toBe("Skip for now");
    fireEvent.click(finish());
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("flag ON: the phone tree offers no skip at all, and the action asks for the resume", () => {
    vi.stubGlobal("fetch", (fetchMock = vi.fn()));
    render(<OnboardingStep2 onBack={() => {}} onFinish={() => {}} isSaving={false} authToken="t" />);
    const phone = screen.getByTestId("btn-onboarding-finish-mobile").closest(".lg\\:hidden") as HTMLElement;
    const skips = Array.from(phone.querySelectorAll("button")).filter(
      (b) => /skip/i.test(b.textContent || "") || /skip/i.test(b.getAttribute("aria-label") || "")
    );
    // Resume is required, so the phone tree has no skip control for either card.
    expect(skips).toHaveLength(0);
    expect(finish().textContent).toBe("Add resume to continue");
  });
});
