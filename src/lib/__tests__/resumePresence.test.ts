import { describe, expect, it } from "vitest";
import {
  NO_ONBOARDING_RESUME,
  fetchOnboardingResumePresence,
  resumeStateFrom,
  type OnboardingResumePresence,
} from "@/lib/resume/presence";

const UID = "11111111-2222-3333-4444-555555555555";
const PATH = `${UID}/onboarding/1.pdf`;

function fakeClient(opts: {
  userId?: string | null;
  upload?: { storage_path?: string } | null;
  uploadError?: { message: string } | null;
  profile?: { parse_status?: string; source_storage_path?: string } | null;
  profileError?: { message: string } | null;
  throws?: boolean;
}) {
  if (opts.throws) throw new Error("client unavailable");
  return {
    auth: {
      getSession: async () => ({
        data: { session: opts.userId === null ? null : { user: { id: opts.userId ?? UID } } },
      }),
    },
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () =>
            table === "onboarding_resume_uploads"
              ? { data: opts.upload ?? null, error: opts.uploadError ?? null }
              : { data: opts.profile ?? null, error: opts.profileError ?? null },
        }),
      }),
    }),
  } as any;
}

describe("resumeStateFrom: a resume at either door counts as a resume", () => {
  const parsed: OnboardingResumePresence = { hasUpload: true, usable: true, storagePath: PATH };
  const unreadable: OnboardingResumePresence = { hasUpload: true, usable: false, storagePath: PATH };

  it("keeps a confirmed candidate profile as confirmed", () => {
    expect(resumeStateFrom(true, null)).toBe("confirmed");
    expect(resumeStateFrom(true, unreadable)).toBe("confirmed");
  });

  it("counts a parsed onboarding upload as confirmed with no candidate row", () => {
    expect(resumeStateFrom(false, parsed)).toBe("confirmed");
  });

  it("counts an upload that could not be used as unconfirmed, never as none", () => {
    expect(resumeStateFrom(false, unreadable)).toBe("unconfirmed");
  });

  it("is none only when both stores are empty", () => {
    expect(resumeStateFrom(false, NO_ONBOARDING_RESUME)).toBe("none");
    expect(resumeStateFrom(false, null)).toBe("none");
    expect(resumeStateFrom(false, undefined)).toBe("none");
  });
});

describe("fetchOnboardingResumePresence", () => {
  it("reads a parsed profile that belongs to the current file as usable", async () => {
    const presence = await fetchOnboardingResumePresence(
      undefined,
      fakeClient({ upload: { storage_path: PATH }, profile: { parse_status: "parsed", source_storage_path: PATH } })
    );
    expect(presence).toEqual({ hasUpload: true, usable: true, storagePath: PATH });
  });

  it("does not trust a profile parsed from an older file", async () => {
    const presence = await fetchOnboardingResumePresence(
      UID,
      fakeClient({
        upload: { storage_path: `${UID}/onboarding/new.pdf` },
        profile: { parse_status: "parsed", source_storage_path: PATH },
      })
    );
    expect(presence.usable).toBe(false);
    expect(presence.hasUpload).toBe(true);
    expect(presence.storagePath).toBe(`${UID}/onboarding/new.pdf`);
  });

  it("reports a failed parse as a file on record, not as usable", async () => {
    const presence = await fetchOnboardingResumePresence(
      UID,
      fakeClient({ upload: { storage_path: PATH }, profile: { parse_status: "failed", source_storage_path: PATH } })
    );
    expect(presence).toEqual({ hasUpload: true, usable: false, storagePath: PATH });
  });

  it("falls back to the profile row when the pointer table cannot be read", async () => {
    const presence = await fetchOnboardingResumePresence(
      UID,
      fakeClient({
        uploadError: { message: 'relation "onboarding_resume_uploads" does not exist' },
        profile: { parse_status: "parsed", source_storage_path: PATH },
      })
    );
    expect(presence.usable).toBe(true);
    expect(presence.storagePath).toBe(PATH);
  });

  it("is empty for a signed-out visitor, an empty account and any failure", async () => {
    expect(await fetchOnboardingResumePresence(undefined, fakeClient({ userId: null }))).toEqual(NO_ONBOARDING_RESUME);
    expect(await fetchOnboardingResumePresence(UID, fakeClient({}))).toEqual(NO_ONBOARDING_RESUME);
    expect(
      await fetchOnboardingResumePresence(
        UID,
        fakeClient({ uploadError: { message: "nope" }, profileError: { message: "nope" } })
      )
    ).toEqual(NO_ONBOARDING_RESUME);
  });
});
