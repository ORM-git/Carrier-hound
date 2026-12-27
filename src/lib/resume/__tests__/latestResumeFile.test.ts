/**
 * `getLatestResumeFile` answers "is there a resume file for this account", and /resume branches on the answer:
 * a non-null path draws the stored-file state and, in the same `if`, SKIPS the onboarding read that decides whether
 * the resume was actually parsed (`src/app/resume/page.tsx`, `if (!latest)`).
 *
 * Supabase's `list()` returns a subfolder as an entry. Onboarding uploads live at `<uid>/onboarding/<file>`
 * (`buildResumeStoragePath`), Resume-page uploads at `<uid>/<ts>_<name>`, so an account that has only ever uploaded at
 * onboarding Step 2 has exactly one top-level entry: the folder "onboarding". Read as a file, it made the page skip
 * the onboarding read and tell a reader whose resume had been parsed, and was being ranked with, that its details
 * "were not confirmed... Upload it again". Remove the `entry.id` filter below and the first two cells go red.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const USER = "resume-user";
const h = vi.hoisted(() => ({
  list: async (_path: string, _opts: any): Promise<{ data: any[] | null; error: any }> => ({ data: [], error: null }),
  listCalls: [] as Array<{ path: string; opts: any }>,
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: "resume-user" } } } }) },
    storage: {
      from: () => ({
        list: async (path: string, opts: any) => {
          h.listCalls.push({ path, opts });
          return h.list(path, opts);
        },
      }),
    },
  }),
}));

import { getLatestResumeFile } from "@/lib/resume/storage";

beforeEach(() => {
  h.listCalls = [];
  h.list = async () => ({ data: [], error: null });
});

describe("getLatestResumeFile", () => {
  it("a folder is not a file: an onboarding-only account has no Resume-page file", async () => {
    h.list = async () => ({ data: [{ name: "onboarding", id: null, metadata: null }], error: null });
    await expect(getLatestResumeFile(USER)).resolves.toBeNull();
  });

  it("a folder does not hide the file behind it", async () => {
    h.list = async () => ({
      data: [
        { name: "onboarding", id: null, metadata: null },
        { name: "1733900000000_cv.pdf", id: "3f1c", metadata: { size: 10 } },
      ],
      error: null,
    });
    await expect(getLatestResumeFile(USER)).resolves.toBe(`${USER}/1733900000000_cv.pdf`);
  });

  it("the newest object is the answer when there is only one", async () => {
    h.list = async () => ({ data: [{ name: "1733900000000_cv.pdf", id: "3f1c", metadata: { size: 10 } }], error: null });
    await expect(getLatestResumeFile(USER)).resolves.toBe(`${USER}/1733900000000_cv.pdf`);
  });

  it("a storage error is unknown, which reads as no file", async () => {
    h.list = async () => ({ data: null, error: { message: "offline" } });
    await expect(getLatestResumeFile(USER)).resolves.toBeNull();
  });

  it("lists the user's own prefix, and asks for more than one entry so a folder cannot crowd out the file", async () => {
    h.list = async () => ({ data: [], error: null });
    await getLatestResumeFile(USER);
    expect(h.listCalls).toHaveLength(1);
    expect(h.listCalls[0].path).toBe(USER);
    expect(h.listCalls[0].opts.limit).toBeGreaterThan(1);
  });
});
