// Main's decision, 21 Dec: the onboarding door writes the reader's parsed email and phone where the Resume
// page door already writes them (candidate_profiles), so one resume does not produce two different profiles
// depending on which door it came through. These pin the rules: only email and phone, never overwrite, and
// nothing written when there is nothing to write.
import { describe, expect, it, vi } from "vitest";
import { extractResumeContact } from "@/lib/onboarding/resumeProfile";
import { saveOnboardingContact } from "@/lib/onboarding/resumeParse";

const USER = "11111111-2222-3333-4444-555555555555";

function admin(existing: any = null, opts: { selectError?: any; upsertError?: any } = {}) {
  const writes: any[] = [];
  return {
    writes,
    from: vi.fn(() => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: existing, error: opts.selectError ?? null }) }) }),
      upsert: async (row: any) => {
        writes.push(row);
        return { error: opts.upsertError ?? null };
      },
    })),
  };
}

describe("extractResumeContact", () => {
  it("reads the email and the phone the parser already extracts, and nothing else", () => {
    const text = [
      "Ravi Kumar",
      "ravi.kumar@example.com | +91 98765 43210 | Pune, India",
      "Senior Backend Engineer at Acme (2020 - 2024)",
      "Skills: Python, SQL, AWS",
    ].join("\n");
    const contact = extractResumeContact(text);
    expect(contact.email).toBe("ravi.kumar@example.com");
    expect(contact.phone.replace(/\D/g, "")).toContain("9876543210");
    expect(Object.keys(contact).sort()).toEqual(["email", "phone"]);
  });

  it("returns empty strings rather than throwing on rubbish", () => {
    expect(extractResumeContact("")).toEqual({ email: "", phone: "" });
    expect(extractResumeContact("no contact here at all")).toEqual({ email: "", phone: "" });
  });
});

describe("saveOnboardingContact", () => {
  it("writes the email and the phone, and only those columns plus the key", async () => {
    const a = admin(null);
    const ok = await saveOnboardingContact(a as any, USER, { email: "ravi@example.com", phone: "+91 98765 43210" });
    expect(ok).toBe(true);
    expect(a.writes).toHaveLength(1);
    expect(Object.keys(a.writes[0]).sort()).toEqual(["email", "phone", "updated_at", "user_id"]);
    expect(a.writes[0]).toMatchObject({ user_id: USER, email: "ravi@example.com", phone: "+91 98765 43210" });
  });

  it("never overwrites a row that already holds contact", async () => {
    const a = admin({ email: "kept@example.com", phone: "+91 90000 00000", confirmed_at: null });
    expect(await saveOnboardingContact(a as any, USER, { email: "new@example.com", phone: "+91 1" })).toBe(false);
    expect(a.writes).toHaveLength(0);
  });

  it("never overwrites a confirmed row, even one with no contact", async () => {
    const a = admin({ email: "", phone: "", confirmed_at: "2026-12-01T00:00:00Z" });
    expect(await saveOnboardingContact(a as any, USER, { email: "new@example.com", phone: "" })).toBe(false);
    expect(a.writes).toHaveLength(0);
  });

  it("writes nothing when the parse produced no contact", async () => {
    const a = admin(null);
    expect(await saveOnboardingContact(a as any, USER, { email: "", phone: "" })).toBe(false);
    expect(a.writes).toHaveLength(0);
  });

  it("a database error is swallowed, never thrown at the upload", async () => {
    expect(await saveOnboardingContact(admin(null, { selectError: { message: "boom" } }) as any, USER, { email: "x@y.z", phone: "" })).toBe(false);
    const b = admin(null, { upsertError: { message: "boom" } });
    expect(await saveOnboardingContact(b as any, USER, { email: "x@y.z", phone: "" })).toBe(false);
  });
});
