// @vitest-environment jsdom
/** Row 409: a store that did not answer is not an account with no resume. */
import { beforeEach, describe, expect, it } from "vitest";
import { fetchOnboardingResumePresence, resumeStateFrom } from "@/lib/resume/presence";
import { candidateProfileReadFailed, clearCandidateProfileMemoryCache, getCandidateProfile } from "@/lib/resume/storage";

type Answer = { data?: unknown; error?: unknown } | Error;
const UPLOADS = "onboarding_resume_uploads";
const PROFILES = "onboarding_resume_profiles";
const down = { error: { message: "statement timeout" } };

const client = (answers: Record<string, Answer>) => ({
  auth: { getSession: async () => ({ data: { session: { user: { id: "u-1" } } } }) },
  from: (table: string) => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => {
          const answer = answers[table] ?? {};
          if (answer instanceof Error) throw answer;
          return { data: null, error: null, ...answer };
        },
      }),
    }),
  }),
});

async function stateFor(answers: Record<string, Answer>) {
  let readFailed = false;
  const presence = await fetchOnboardingResumePresence("u-1", client(answers), () => { readFailed = true; });
  return resumeStateFrom(false, presence, readFailed);
}

describe("the onboarding store", () => {
  it.each([
    ["both reads fail", { [UPLOADS]: down, [PROFILES]: down }],
    ["the read throws", { [UPLOADS]: new Error("network"), [PROFILES]: {} }],
    ["the file is on record and its parsed row cannot be read", { [UPLOADS]: { data: { storage_path: "u-1/r.pdf" } }, [PROFILES]: down }],
    ["the file's row cannot be read and there is no parsed row", { [UPLOADS]: down, [PROFILES]: {} }],
  ])("is failed, not none, when %s", async (_name, answers) => {
    expect(await stateFor(answers)).toBe("failed");
  });

  it("is none when both reads answer and hold nothing", async () => {
    expect(await stateFor({})).toBe("none");
  });

  it("stays confirmed on a parsed row when only the file's row cannot be read", async () => {
    expect(await stateFor({ [UPLOADS]: down, [PROFILES]: { data: { parse_status: "parsed", source_storage_path: "u-1/r.pdf" } } })).toBe("confirmed");
  });

  it("stays confirmed on a parsed row when the other store failed", () => {
    expect(resumeStateFrom(false, { hasUpload: true, usable: true, storagePath: "u-1/r.pdf" }, true)).toBe("confirmed");
  });
});

describe("the resume page's store", () => {
  beforeEach(() => {
    clearCandidateProfileMemoryCache();
    localStorage.clear();
  });

  it.each([["an error", down], ["a throw", new Error("network")]])("says that the read failed on %s", async (_name, answer) => {
    await getCandidateProfile("u-1", client({}));
    expect(candidateProfileReadFailed()).toBe(false);
    expect(await getCandidateProfile("u-1", client({ candidate_profiles: answer }))).toBeNull();
    expect(candidateProfileReadFailed()).toBe(true);
  });

  it("says so when it cannot find out who the reader is", async () => {
    await getCandidateProfile("u-1", client({}));
    const noSession = { auth: { getSession: async () => { throw new Error("session read"); } } };
    expect(await getCandidateProfile(undefined, noSession)).toBeNull();
    expect(candidateProfileReadFailed()).toBe(true);
  });

  it("does not say so when the store answers with no row, also after a failure", async () => {
    await getCandidateProfile("u-1", client({ candidate_profiles: down }));
    expect(await getCandidateProfile("u-1", client({}))).toBeNull();
    expect(candidateProfileReadFailed()).toBe(false);
  });
});
