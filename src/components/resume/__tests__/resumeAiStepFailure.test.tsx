// @vitest-environment jsdom
/**
 * Card D, 1 Jan 2027: a Pro reader whose AI step failed was told nothing. Live on 28 Dec (build 414128bf554c) both
 * uploads answered /api/ai 503 and the review showed the parser's own output as if it were complete.
 *
 * The real component, parser and client AI module run here; only the /api/ai answer changes between cells. The notice
 * has to follow that answer: on the screen when it fails, absent when it succeeds.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: any) => <a href={href} {...p}>{children}</a> }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "token" } } }) } }),
}));
vi.mock("@/lib/billing/subscription", () => ({ getProAccessStatus: async () => ({ isPro: true, isDefinitive: true }) }));
vi.mock("@/lib/resume/storage", () => ({
  getCandidateProfile: async () => null,
  deleteCandidateProfile: vi.fn(),
  saveCandidateProfileLocally: vi.fn(),
  saveCandidateProfileToSupabase: vi.fn(),
  getLatestResumeFile: async () => null,
}));
const h = vi.hoisted(() => ({ extract: vi.fn() }));
vi.mock("@/lib/resume/parser", async () => ({
  ...(await vi.importActual<any>("@/lib/resume/parser")),
  extractTextFromFile: h.extract,
}));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn(), phIdentify: vi.fn(), phReset: vi.fn(), initPostHog: vi.fn() }));

import Upload from "@/components/resume/ResumeUploadAndConfirm";

const TEXT = `ANKIT VERMA
Backend Engineer
Pune, India | ankit.verma@example.com
EXPERIENCE
Senior Backend Engineer, Acme (2021-Present)
- Built the ingestion platform.
SKILLS
Python, PostgreSQL, Docker
EDUCATION
B.Tech Computer Science, COEP, 2014-2018`;

/** What the model answers when it works: a name spelling and a skill the parser does not produce. */
const AI_ANSWER = {
  name: "Ankit R. Verma",
  headline: "Backend Engineer",
  skills: ["Python", "PostgreSQL", "Docker", "Event streaming"],
  experience: [{ id: "exp-1", company: "Acme", role: "Senior Backend Engineer", startDate: "2021", endDate: "Present", bullets: [] }],
  education: [],
  certifications: [],
};

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const fails = async () => answer(503, { error: "AI temporarily disabled" });
const succeeds = async () => answer(200, { content: JSON.stringify(AI_ANSWER) });
const api = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

const pick = () => new File(["resume"], "resume.txt", { type: "text/plain", lastModified: 1_700_000_000_000 });
const fullName = () => (screen.getByLabelText("Full Name") as HTMLInputElement).value;
const notice = () => screen.queryByTestId("resume-ai-failed");

const upload = async (props: Record<string, unknown> = {}) => {
  render(<Upload selectedFile={pick()} reviewOnly isPro {...props} />);
  await screen.findByText("Review resume details");
};
const paste = async () => {
  fireEvent.click(await screen.findByRole("button", { name: /Paste plain text/i }));
  fireEvent.change(screen.getByPlaceholderText(/Paste your resume contents here/i), { target: { value: TEXT } });
  fireEvent.click(screen.getByRole("button", { name: /Parse Pasted Text/i }));
  await screen.findByText("Review resume details");
};

beforeEach(() => {
  h.extract.mockReset().mockResolvedValue(TEXT);
  api.mockReset();
  vi.stubGlobal("fetch", api);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the review screen when the AI step fails", () => {
  it("shows the notice and a way to try again on a 503, over what the parser read", async () => {
    api.mockImplementation(fails);
    await upload();
    expect(api.mock.calls.map(([url]) => url)).toEqual(["/api/ai"]);
    expect(notice()?.getAttribute("role")).toBe("alert");
    expect(notice()?.textContent).toContain(
      "We couldn't finish reading your resume. These details come from a basic scan, so check for anything missing."
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    // The parser's output is still there to review.
    expect(fullName()).toMatch(/ankit verma/i);
    expect(screen.getByText("PostgreSQL")).toBeTruthy();
  });

  it("shows no notice when the AI step succeeds", async () => {
    api.mockImplementation(succeeds);
    await upload();
    expect(api.mock.calls.map(([url]) => url)).toEqual(["/api/ai"]);
    expect(fullName()).toBe("Ankit R. Verma");
    expect(notice()).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("does the same for pasted text: a notice on a 503, none on a success", async () => {
    api.mockImplementation(fails);
    render(<Upload isPro />);
    await paste();
    expect(notice()).not.toBeNull();
    expect(fullName()).toMatch(/ankit verma/i);
    cleanup();

    api.mockImplementation(succeeds);
    render(<Upload isPro />);
    await paste();
    expect(fullName()).toBe("Ankit R. Verma");
    expect(notice()).toBeNull();
  });

  it("counts an answer that cannot be used, and a request that never lands, as failures", async () => {
    api.mockImplementation(async () => answer(200, { content: "{not json" }));
    await upload();
    expect(notice()).not.toBeNull();
    cleanup();

    api.mockRejectedValue(new TypeError("Failed to fetch"));
    await upload();
    expect(notice()).not.toBeNull();
  });

  it("says nothing to a reader without Pro, whose upload never calls the AI step", async () => {
    api.mockImplementation(fails);
    await upload({ isPro: false });
    expect(api).not.toHaveBeenCalled();
    expect(notice()).toBeNull();
  });
});

describe("trying the AI step again", () => {
  it("brings the AI details in, drops the notice and keeps what the reader typed meanwhile", async () => {
    api.mockImplementationOnce(fails).mockImplementation(succeeds);
    await upload();
    fireEvent.change(screen.getByLabelText("Phone"), { target: { value: "+91 98765 43210" } });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(notice()).toBeNull());
    expect(api).toHaveBeenCalledTimes(2);
    expect(fullName()).toBe("Ankit R. Verma");
    expect(screen.getByText("Event streaming")).toBeTruthy();
    expect((screen.getByLabelText("Phone") as HTMLInputElement).value).toBe("+91 98765 43210");
  });

  it("does not overwrite a field the AI also answers once the reader has corrected it", async () => {
    api.mockImplementationOnce(fails).mockImplementation(succeeds);
    await upload();
    fireEvent.change(screen.getByLabelText("Full Name"), { target: { value: "Ankit V." } });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(notice()).toBeNull());
    expect(fullName()).toBe("Ankit V.");
    expect(screen.getByText("Event streaming")).toBeTruthy();
  });

  it("keeps the notice, the button and the parser's details when it fails again, and still works after that", async () => {
    api.mockImplementationOnce(fails).mockImplementationOnce(fails).mockImplementation(succeeds);
    await upload();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect((screen.getByRole("button", { name: "Trying again..." }) as HTMLButtonElement).disabled).toBe(true);
    await screen.findByRole("button", { name: "Try again" });
    expect(notice()).not.toBeNull();
    expect(fullName()).toMatch(/ankit verma/i);

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(notice()).toBeNull());
    expect(screen.getByText("Event streaming")).toBeTruthy();
  });

  it("belongs to the document it failed on: the sample resume carries no notice and a late answer does not land on it", async () => {
    let land: (r: Response) => void = () => {};
    api.mockImplementationOnce(fails).mockImplementationOnce(() => new Promise((resolve) => { land = resolve; }));
    render(<Upload isPro />);
    await paste();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: /Load Sample Resume/i }));
    expect(fullName()).toBe("Alex Morgan");
    expect(notice()).toBeNull();
    land(await succeeds());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fullName()).toBe("Alex Morgan");
  });
});
