import { beforeEach, describe, it, expect, vi } from "vitest";
import fs from "fs";
import path from "path";
import {
  EMPTY_RESUME_PROFILE,
  PROFILE_LIMITS,
  cleanSkillItem,
  extractTimeline,
  hasProfileSignal,
  mergeAiProfile,
  normalizeStoredProfile,
  parseMonthIndex,
  parseResumeProfileRules,
  rolesFromHeadline,
  yearsFromRanges,
} from "../onboarding/resumeProfile";
import {
  _resetPointerEmbedUnsupportedForTests,
  loadResumeProfileForRanking,
  parseOnboardingResume,
  saveResumeProfile,
  storedFailureReason,
  summarizeOutcome,
  type ResumeParseOutcome,
} from "../onboarding/resumeParse";

const NOW = new Date("2026-11-18T00:00:00Z");
const FIX = path.join(process.cwd(), "tests/fixtures/onboarding-resume");
const fixture = (name: string) => new Uint8Array(fs.readFileSync(path.join(FIX, name)));

const LINKEDIN_TEXT = [
  "Contact",
  "www.linkedin.com/in/priya-sharma-test",
  "Top Skills",
  "Python",
  "SQL",
  "Tableau",
  "Priya Sharma",
  "Senior Data Analyst at Acme Analytics",
  "Bengaluru, Karnataka, India",
  "Summary",
  "Analyst with experience in dashboards.",
  "Experience",
  "Acme Analytics",
  "Senior Data Analyst",
  "March 2021 - Present (5 years 9 months)",
  "Beta Corp",
  "Data Analyst",
  "July 2018 - February 2021 (2 years 8 months)",
  "Education",
  "Indian Institute of Technology, Delhi",
  "Bachelor of Technology - BTech, Computer Science · (2014 - 2018)",
].join("\n");

describe("rules parser", () => {
  it("parses a LinkedIn 'Save to PDF' layout into titles, skills, years, education, location, roles", () => {
    const p = parseResumeProfileRules(LINKEDIN_TEXT, NOW);
    expect(p.jobTitles).toEqual(["Senior Data Analyst", "Data Analyst"]);
    expect(p.skills.slice(0, 3)).toEqual(["Python", "SQL", "Tableau"]);
    // Jul 2018 .. Nov 2026 inclusive = 101 months
    expect(p.yearsOfExperience).toBe(8.4);
    expect(p.education).toEqual([
      { degree: "Bachelor of Technology - BTech, Computer Science", institution: "Indian Institute of Technology, Delhi", year: "2018" },
    ]);
    expect(p.location).toBe("Bengaluru, Karnataka, India");
    expect(p.preferredRoles[0]).toBe("Senior Data Analyst");
    expect(p.preferredRoles).not.toContain("Acme Analytics");
  });

  it("never stores name, email, phone or URLs", () => {
    const text = `Jane Doe\njane@example.com | +91 98765 43210 | https://janedoe.dev\nBackend Engineer\nPune, Maharashtra\nExperience\nBackend Engineer - Foo Jan 2022 - Present\nSkills\nGo, PostgreSQL`;
    const json = JSON.stringify(parseResumeProfileRules(text, NOW));
    expect(json).not.toMatch(/Jane|jane@|98765|https?:/);
  });

  it("strips markup and prompt-like junk from fields", () => {
    const text = `X\nData Engineer\nPune, Maharashtra\nExperience\n<script>alert(1)</script>Data Engineer - Foo Jan 2021 - Present\nSkills\n<img src=x onerror=alert(1)>, Spark`;
    const p = parseResumeProfileRules(text, NOW);
    expect(JSON.stringify(p)).not.toMatch(/<script|onerror|<img/i);
    expect(p.skills).toContain("Spark");
  });

  it("returns an empty profile for empty or unreadable text", () => {
    expect(parseResumeProfileRules("", NOW)).toEqual(EMPTY_RESUME_PROFILE);
    expect(hasProfileSignal(parseResumeProfileRules("   \n  ", NOW))).toBe(false);
  });

  it("does not count education date ranges as work experience", () => {
    const { titles, ranges } = extractTimeline(
      ["Education", "Some University", "B.Sc Physics 2014 - 2018"],
      NOW
    );
    expect(titles).toEqual([]);
    expect(ranges).toEqual([]);
  });

  it("merges overlapping ranges and handles month formats", () => {
    expect(parseMonthIndex("Sept 2020", NOW)).toBe(2020 * 12 + 8);
    expect(parseMonthIndex("03/2019", NOW)).toBe(2019 * 12 + 2);
    expect(parseMonthIndex("Present", NOW)).toBe(2026 * 12 + 10);
    expect(parseMonthIndex("someday", NOW)).toBeNull();
    // Jan-Dec 2020 and Jun 2020-Jun 2021 overlap -> 18 months
    expect(yearsFromRanges([[2020 * 12, 2021 * 12], [2020 * 12 + 5, 2021 * 12 + 6]])).toBe(1.5);
    expect(yearsFromRanges([])).toBeNull();
    expect(yearsFromRanges([[1900 * 12, 2026 * 12]])).toBe(PROFILE_LIMITS.maxYears);
  });

  it("splits a headline into roles without the employer", () => {
    expect(rolesFromHeadline("Senior Data Analyst at Acme | SQL · Python")).toEqual(["Senior Data Analyst", "SQL", "Python"]);
    expect(rolesFromHeadline(null)).toEqual([]);
  });
});

describe("AI merge and stored-profile normalization", () => {
  const rules = parseResumeProfileRules(LINKEDIN_TEXT, NOW);

  it("prefers AI values and fills gaps from rules", () => {
    const merged = mergeAiProfile(
      {
        headline: "Analytics Lead",
        skills: ["dbt", "SQL"],
        experience: [
          { id: "e1", company: "Acme", role: "Analytics Lead", startDate: "Jan 2020", endDate: "Present", bullets: [] },
          { id: "e2", company: "X", role: "Role Title (Needs Confirmation)", startDate: "", endDate: "", bullets: [] },
        ],
        education: [],
      },
      rules,
      NOW
    );
    expect(merged.jobTitles[0]).toBe("Analytics Lead");
    expect(merged.jobTitles).not.toContain("Role Title (Needs Confirmation)");
    expect(merged.skills.slice(0, 2)).toEqual(["dbt", "SQL"]);
    expect(merged.skills.filter((s) => s.toLowerCase() === "sql")).toHaveLength(1);
    // 8.4, and it is the rules' own figure rather than a new one - the same number the rules cell above asserts for this
    // fixture. Where it comes from, so the diff can be checked against the fixture instead of taken on trust:
    //   rules:  Data Analyst        Jul 2018 - Feb 2021  ┐ contiguous, so one interval
    //           Senior Data Analyst Mar 2021 - Present  ┘ Jul 2018 .. Nov 2026 = 101 months = 8.4 years
    //   model:  Analytics Lead      Jan 2020 - Present      = 83 months = 6.9 years
    // The model's interval sits INSIDE the rules' interval, so the union is the rules' 101 months: 8.4, not the 6.9 the
    // model's single role supports. The extra year and a half is Jul 2018 - Dec 2019 (18 months), the part of the Data
    // Analyst role that starts before the model's Analytics Lead does - real work the model's one entry never covered,
    // which is exactly the evidence the old `aiYears ?? rules.yearsOfExperience` threw away.
    expect(merged.yearsOfExperience).toBe(8.4);
    expect(merged.education).toEqual(rules.education);
    expect(merged.location).toBe(rules.location);
    expect(merged.preferredRoles[0]).toBe("Analytics Lead");
  });

  it("ignores a non-object AI result", () => {
    expect(mergeAiProfile(null, rules, NOW)).toBe(rules);
  });

  it("normalizes stored JSON, rejects junk and enforces the size cap", () => {
    expect(normalizeStoredProfile(null)).toBeNull();
    expect(normalizeStoredProfile([1, 2])).toBeNull();
    const big = normalizeStoredProfile({ skills: Array.from({ length: 500 }, (_, i) => `skill-${i}-${"x".repeat(50)}`), jobTitles: [42, "Dev"] });
    expect(big!.skills.length).toBe(PROFILE_LIMITS.skills);
    expect(big!.jobTitles).toEqual(["Dev"]);
    expect(JSON.stringify(big).length).toBeLessThanOrEqual(PROFILE_LIMITS.maxJsonBytes);
  });
});

describe("parseOnboardingResume (extract + rules + existing AI operation)", () => {
  const ctx = { clientIp: "1.2.3.4", authHeader: "Bearer good", env: { X: "1" }, supabaseAdmin: { id: "admin" } };

  it("uses the AI result when the existing AI pipeline returns 200", async () => {
    const executeAi = vi.fn(async () => ({
      statusCode: 200,
      body: { success: true, result: { skills: ["Looker"], experience: [{ role: "BI Analyst", startDate: "2019", endDate: "Present" }] } },
    }));
    const out = await parseOnboardingResume(fixture("linkedin-style.pdf"), "pdf", ctx, { executeAi: executeAi as any, now: NOW });
    expect(out.status).toBe("parsed");
    expect(out.source).toBe("ai");
    expect(out.profile.jobTitles[0]).toBe("BI Analyst");
    expect(out.profile.skills).toEqual(expect.arrayContaining(["Looker", "Python", "SQL"]));
    // Called through executeAiCore's contract: allowlisted op, user's own bearer token, same env/admin
    const [ip, auth, body, deps] = (executeAi.mock.calls[0] as unknown) as any[];
    expect(ip).toBe("1.2.3.4");
    expect(auth).toBe("Bearer good");
    expect(body.operation).toBe("resume_extraction");
    expect(typeof body.params.rawText).toBe("string");
    expect(deps.env).toEqual({ X: "1" });
    expect(deps.getSupabaseAdmin()).toEqual({ id: "admin" });
  });

  it.each([
    ["Pro required (403)", async () => ({ statusCode: 403, body: { code: "PRO_REQUIRED" } })],
    ["rate limited (429)", async () => ({ statusCode: 429, body: {} })],
    ["kill switch / budget (503)", async () => ({ statusCode: 503, body: {} })],
    ["throws", async () => { throw new Error("boom"); }],
    ["non-object result", async () => ({ statusCode: 200, body: { result: "text" } })],
  ])("falls back to rules when the AI step is unavailable: %s", async (_label, impl) => {
    const out = await parseOnboardingResume(fixture("resume.docx"), "docx", ctx, { executeAi: vi.fn(impl) as any, now: NOW });
    expect(out.status).toBe("parsed");
    expect(out.source).toBe("rules");
    expect(out.profile.jobTitles).toEqual(["Frontend Engineer", "Junior Developer"]);
  });

  it("falls back to rules when the AI step times out", async () => {
    const never = vi.fn(() => new Promise(() => {}));
    const out = await parseOnboardingResume(fixture("resume.docx"), "docx", ctx, { executeAi: never as any, aiTimeoutMs: 20, now: NOW });
    expect(out.source).toBe("rules");
  });

  it("reports scanned and empty files as failed without calling AI", async () => {
    const executeAi = vi.fn();
    const scanned = await parseOnboardingResume(fixture("scanned.pdf"), "pdf", ctx, { executeAi: executeAi as any });
    expect(scanned).toMatchObject({ status: "failed", failureReason: "scanned_pdf", source: null });
    const empty = await parseOnboardingResume(new TextEncoder().encode("%PDF-1.7\n%%EOF"), "pdf", ctx, { executeAi: executeAi as any });
    expect(empty).toMatchObject({ status: "failed", failureReason: "no_text" });
    expect(executeAi).not.toHaveBeenCalled();
  });

  it("marks readable text with nothing usable as not_a_resume", async () => {
    const pdfText = "BT /F1 12 Tf (" + "lorem ipsum dolor sit amet ".repeat(4) + ") Tj ET";
    const pdf = new TextEncoder().encode(
      `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] >>\nendobj\n` +
        `3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n` +
        `4 0 obj\n<< /Length ${pdfText.length} >>\nstream\n${pdfText}\nendstream\nendobj\n5 0 obj\n<< /Type /Font /Subtype /Type1 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF`
    );
    const out = await parseOnboardingResume(pdf, "pdf", null, { now: NOW });
    // Read perfectly and full of nothing: an application form or a cover letter. It is not a parse error, and telling
    // the reader it was one gave them nothing to do (measured 19 Dec 2026).
    expect(out).toMatchObject({ status: "failed", failureReason: "not_a_resume" });
  });

  /**
   * A PDF whose text came out one glyph per line, which is the shape a font or encoding problem leaves behind. Each
   * character is its own Tj followed by a Td with a y move, so the extractor starts a new line per glyph; a space is
   * emitted as its own glyph, which is the only trace a word break leaves in that stream.
   */
  const glyphPerLinePdf = (text: string): Uint8Array => {
    const ops: string[] = ["BT", "/F1 12 Tf", "72 760 Td"];
    for (const ch of text) {
      const escaped = ch.replace(/[()\\]/g, (m) => `\\${m}`);
      ops.push(`(${escaped}) Tj`, "0 -12 Td");
    }
    ops.push("ET");
    const pdfText = ops.join("\n");
    // Latin-1, one byte per character: the stream length in the dictionary is bytes, and a UTF-8 encode of non-ASCII
    // glyphs would make it disagree and the page fail to parse at all.
    const latin1 = (v: string) => Uint8Array.from(v, (c) => c.charCodeAt(0) & 0xff);
    return latin1(
      `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] >>\nendobj\n` +
        `3 0 obj\n<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n` +
        `4 0 obj\n<< /Length ${pdfText.length} >>\nstream\n${pdfText}\nendstream\nendobj\n5 0 obj\n<< /Type /Font /Subtype /Type1 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF`
    );
  };

  it("classifies a glyph-per-line text that no join can turn into words as garbled_text", async () => {
    // Latin-1-range mojibake, the shape a UTF-8 stream read as single bytes leaves: glyphs, not words.
    const mojibake = "Ã©Ã¨Ã Ã¬Ã²Ã¹Ã±Ã¼Ã§Ã¦Ã¸Ã¥Ã¦".repeat(80).slice(0, 1200);
    const out = await parseOnboardingResume(glyphPerLinePdf(mojibake), "pdf", null, { now: NOW });
    expect(out).toMatchObject({ status: "failed", failureReason: "garbled_text" });
  });

  it("repairs a glyph-per-line document whose words survived, instead of failing it", async () => {
    const cv =
      "Frontend Engineer Jan 2020 - Present. Skills: React TypeScript Node.js CSS HTML Git Jest Figma " +
      "Senior Developer Mar 2018 - Dec 2019. Skills: JavaScript Redux Sass Webpack Docker SQL ".repeat(3);
    const out = await parseOnboardingResume(glyphPerLinePdf(cv), "pdf", null, { now: NOW });
    expect(out.status).toBe("parsed");
    expect(typeof out.profile.yearsOfExperience).toBe("number");
  });
});

/** Table-aware fake of the service-role client for the two onboarding tables. */
function fakeAdmin(opts: {
  pointer?: string | null;
  profileRow?: any;
  upsertError?: any;
  readError?: any;
  throws?: boolean;
  /** Answer the embedded profile read with PGRST200, the way a schema without the relation would. */
  embedError?: boolean;
  /** Answer the embedded read with the profile row but no attached pointer - the shape a dropped embed leaves. */
  dropEmbed?: boolean;
  rpcHandler?: (fn: string, args: any) => Promise<{ data: any; error: any }>;
} = {}) {
  const upserts: any[] = [];
  let currentPointer = opts.pointer;
  const admin = {
    upserts,
    setPointer: (p: string) => { currentPointer = p; },
    rpc: vi.fn(async (fn: string, args: any) => {
      if (opts.throws) throw new Error("reset");
      if (opts.rpcHandler) return opts.rpcHandler(fn, args);
      if (fn === "save_onboarding_resume_profile") {
        if (opts.readError) return { data: null, error: opts.readError };
        if (opts.upsertError) return { data: null, error: opts.upsertError };
        if (currentPointer !== args.p_storage_path) return { data: false, error: null };
        upserts.push({
          table: "onboarding_resume_profiles",
          row: {
            user_id: args.p_user_id,
            source_storage_path: args.p_storage_path,
            parse_status: args.p_parse_status,
            parse_source: args.p_parse_source,
            failure_reason: args.p_failure_reason,
            profile: args.p_profile,
          },
          o: { onConflict: "user_id" },
        });
        return { data: true, error: null };
      }
      return { data: null, error: { message: "unknown rpc" } };
    }),
    from: vi.fn((table: string) => ({
      select: (cols: string) => ({
        eq: () => ({
          maybeSingle: async () => {
            if (opts.throws) throw new Error("reset");
            if (table === "onboarding_resume_uploads") {
              return { data: currentPointer ? { storage_path: currentPointer } : null, error: opts.readError ?? null };
            }
            // The embedded shape (28 Dec 2026): one read returns the profile row with its pointer attached. A fake that
            // answered only the profile would make the embed path look like "no resume" for every reader. The failure
            // is keyed on the SELECT asking for the embed, so the fallback's plain read still works.
            const wantsEmbed = String(cols).includes("onboarding_resume_uploads(");
            if (wantsEmbed && opts.embedError) return { data: null, error: { code: "PGRST200", message: "no relationship" } };
            const profileRow = opts.profileRow ?? null;
            if (!profileRow) return { data: null, error: null };
            if (opts.dropEmbed) return { data: profileRow, error: null };
            return {
              data: wantsEmbed
                ? { ...profileRow, onboarding_resume_uploads: currentPointer ? { storage_path: currentPointer } : null }
                : profileRow,
              error: null,
            };
          },
        }),
      }),
      upsert: async (row: any, o: any) => {
        upserts.push({ table, row, o });
        return { error: opts.upsertError ?? null };
      },
    })),
  };
  return admin;
}

const UID = "11111111-2222-3333-4444-555555555555";
const PATH = `${UID}/onboarding/a.pdf`;
const parsed: ResumeParseOutcome = {
  status: "parsed",
  source: "rules",
  failureReason: null,
  profile: { ...EMPTY_RESUME_PROFILE, jobTitles: ["Data Analyst"], skills: ["SQL"] },
};

describe("saveResumeProfile", () => {
  it("upserts the parsed row for the owner, keyed on user_id", async () => {
    const admin = fakeAdmin({ pointer: PATH });
    expect(await saveResumeProfile(admin, UID, PATH, parsed)).toBe(true);
    expect(admin.upserts).toHaveLength(1);
    const { table, row, o } = admin.upserts[0];
    expect(table).toBe("onboarding_resume_profiles");
    expect(o).toEqual({ onConflict: "user_id" });
    expect(row).toMatchObject({ user_id: UID, source_storage_path: PATH, parse_status: "parsed", parse_source: "rules", failure_reason: null });
    expect(row.profile.jobTitles).toEqual(["Data Analyst"]);
  });

  it("saves failures with a reason and no source", async () => {
    const admin = fakeAdmin({ pointer: PATH });
    await saveResumeProfile(admin, UID, PATH, { status: "failed", source: null, failureReason: "scanned_pdf", profile: EMPTY_RESUME_PROFILE });
    expect(admin.upserts[0].row).toMatchObject({ parse_status: "failed", parse_source: null, failure_reason: "scanned_pdf" });
  });

  it("does not write when a newer upload replaced the pointer, or on read errors", async () => {
    const newer = fakeAdmin({ pointer: `${UID}/onboarding/newer.pdf` });
    expect(await saveResumeProfile(newer, UID, PATH, parsed)).toBe(false);
    expect(newer.upserts).toHaveLength(0);
    const broken = fakeAdmin({ pointer: PATH, readError: { message: "down" } });
    expect(await saveResumeProfile(broken, UID, PATH, parsed)).toBe(false);
    expect(broken.upserts).toHaveLength(0);
  });

  it("returns false (never throws) when the table is not migrated yet or the client throws", async () => {
    expect(await saveResumeProfile(fakeAdmin({ pointer: PATH, upsertError: { code: "42P01", message: "relation does not exist" } }), UID, PATH, parsed)).toBe(false);
    expect(await saveResumeProfile(fakeAdmin({ throws: true }), UID, PATH, parsed)).toBe(false);
  });

  it("interleaving test: newer upload replaces pointer before older save runs; older save returns false atomically", async () => {
    const PATH_OLD = `${UID}/onboarding/old.pdf`;
    const PATH_NEW = `${UID}/onboarding/new.pdf`;

    const admin = fakeAdmin({ pointer: PATH_OLD });

    // Newer upload arrives, pointer is updated to PATH_NEW, and its parse saves successfully
    admin.setPointer(PATH_NEW);
    const saveNew = await saveResumeProfile(admin, UID, PATH_NEW, {
      ...parsed,
      profile: { ...parsed.profile, jobTitles: ["Senior Engineer"] },
    });
    expect(saveNew).toBe(true);

    // Slower parse from earlier upload finishes now with PATH_OLD and tries to save
    const saveOld = await saveResumeProfile(admin, UID, PATH_OLD, parsed);
    expect(saveOld).toBe(false);

    // The newer profile is preserved; old profile was never saved
    const savedProfiles = admin.upserts.filter((u) => u.table === "onboarding_resume_profiles");
    expect(savedProfiles).toHaveLength(1);
    expect(savedProfiles[0].row.source_storage_path).toBe(PATH_NEW);
    expect(savedProfiles[0].row.profile.jobTitles).toEqual(["Senior Engineer"]);
  });

  it("fails closed on RPC 57014 (statement timeout / cancel) without non-atomic fallback; interleaved newer upload is preserved", async () => {
    const PATH_OLD = `${UID}/onboarding/old.pdf`;
    const PATH_NEW = `${UID}/onboarding/new.pdf`;

    const admin = fakeAdmin({ pointer: PATH_OLD });

    // Newer upload arrives, pointer is updated to PATH_NEW, and its parse saves successfully
    admin.setPointer(PATH_NEW);
    const saveNew = await saveResumeProfile(admin, UID, PATH_NEW, {
      ...parsed,
      profile: { ...parsed.profile, jobTitles: ["Staff Engineer"] },
    });
    expect(saveNew).toBe(true);

    // Slower parse from earlier upload finishes now with PATH_OLD and tries to save,
    // but encounters RPC error 57014 (canceling statement due to statement timeout)
    let rpcCalledWithOld = false;
    const originalRpc = admin.rpc;
    admin.rpc = vi.fn(async (fn: string, args: any) => {
      if (fn === "save_onboarding_resume_profile" && args.p_storage_path === PATH_OLD) {
        rpcCalledWithOld = true;
        return { data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } };
      }
      return originalRpc(fn, args);
    });

    const saveOld = await saveResumeProfile(admin, UID, PATH_OLD, parsed);
    expect(rpcCalledWithOld).toBe(true);
    // Fails closed: returns false, does NOT fall back to non-atomic upsert
    expect(saveOld).toBe(false);

    // Only the newer profile is in upserts; old profile never overwrote it
    const savedProfiles = admin.upserts.filter((u) => u.table === "onboarding_resume_profiles");
    expect(savedProfiles).toHaveLength(1);
    expect(savedProfiles[0].row.source_storage_path).toBe(PATH_NEW);
    expect(savedProfiles[0].row.profile.jobTitles).toEqual(["Staff Engineer"]);
  });

  it("fails closed when the RPC call hangs past timeout without blocking the upload response", async () => {
    const hangingAdmin = {
      rpc: vi.fn(() => new Promise(() => {})), // never settles
    };
    const t0 = Date.now();
    const saved = await saveResumeProfile(hangingAdmin, UID, PATH, parsed, 50);
    const duration = Date.now() - t0;
    expect(saved).toBe(false);
    expect(duration).toBeLessThan(200);
  });
});

describe("loadResumeProfileForRanking", () => {
  const row = { parse_status: "parsed", source_storage_path: PATH, profile: { jobTitles: ["Data Analyst"], skills: ["SQL"] } };
  beforeEach(() => _resetPointerEmbedUnsupportedForTests());

  it("returns the current parsed profile", async () => {
    const p = await loadResumeProfileForRanking(fakeAdmin({ pointer: PATH, profileRow: row }), UID);
    expect(p?.jobTitles).toEqual(["Data Analyst"]);
  });

  it("ignores stale (older upload), failed, missing and erroring rows", async () => {
    expect(await loadResumeProfileForRanking(fakeAdmin({ pointer: `${UID}/onboarding/new.pdf`, profileRow: row }), UID)).toBeNull();
    expect(await loadResumeProfileForRanking(fakeAdmin({ pointer: PATH, profileRow: { ...row, parse_status: "failed" } }), UID)).toBeNull();
    expect(await loadResumeProfileForRanking(fakeAdmin({ pointer: PATH, profileRow: null }), UID)).toBeNull();
    expect(await loadResumeProfileForRanking(fakeAdmin({ throws: true }), UID)).toBeNull();
  });

  // 28 Dec 2026: the pointer now arrives embedded in the profile read. The rule it enforces is the reason the read
  // exists at all - a profile parsed from an older upload must never be scored - so it is asserted on the embed path by
  // name, not left to the two-read cell above to cover by accident.
  it("the embedded pointer still refuses a profile parsed from an older upload", async () => {
    const stale = await loadResumeProfileForRanking(
      fakeAdmin({ pointer: `${UID}/onboarding/new.pdf`, profileRow: row }),
      UID,
    );
    expect(stale).toBeNull();
  });

  it("a row that arrives without its pointer falls back to the second read, and never reads that as no resume", async () => {
    // The rule the reviewer asked for (28 Dec 2026): an absent embed cannot tell "this reader has no resume" from "the
    // embed silently dropped the relationship", and those have opposite answers. So a profile row with no embedded
    // pointer must cost the second read, and the reader must still be scored. This is the cell that would fail if the
    // branch ever went back to inferring absence from the missing key.
    const admin = fakeAdmin({ pointer: PATH, profileRow: row, dropEmbed: true });
    const profile = await loadResumeProfileForRanking(admin, UID);
    expect(profile?.jobTitles).toEqual(["Data Analyst"]);
    // It really did fall back: the pointer table was read.
    expect(admin.from.mock.calls.map((c: any[]) => c[0])).toContain("onboarding_resume_uploads");
  });

  it("falls back to the two reads when the schema cannot embed, and answers the same", async () => {
    const admin = fakeAdmin({ pointer: PATH, profileRow: row, embedError: true });
    expect((await loadResumeProfileForRanking(admin, UID))?.jobTitles).toEqual(["Data Analyst"]);
    // The fallback keeps the freshness rule too: same profile row, different current pointer.
    expect(await loadResumeProfileForRanking(fakeAdmin({ pointer: `${UID}/onboarding/new.pdf`, profileRow: row, embedError: true }), UID)).toBeNull();
  });

  it("one read on the embed path, two on the fallback", async () => {
    const embedded = fakeAdmin({ pointer: PATH, profileRow: row });
    await loadResumeProfileForRanking(embedded, UID);
    // The uploads table is the one that disappears: the candidate door is a separate read and stays.
    const embedTables = embedded.from.mock.calls.map((c: any[]) => c[0]);
    expect(embedTables).toContain("onboarding_resume_profiles");
    expect(embedTables).not.toContain("onboarding_resume_uploads");

    _resetPointerEmbedUnsupportedForTests();
    const fallback = fakeAdmin({ pointer: PATH, profileRow: row, embedError: true });
    await loadResumeProfileForRanking(fallback, UID);
    const fallbackTables = fallback.from.mock.calls.map((c: any[]) => c[0]);
    expect(fallbackTables).toContain("onboarding_resume_uploads");
  });
});

describe("summarizeOutcome (response to Step 2)", () => {
  it("returns a small summary and nothing when the save failed", () => {
    expect(summarizeOutcome(parsed, true)).toEqual({
      status: "parsed",
      source: "rules",
      jobTitle: "Data Analyst",
      skillsCount: 1,
      topSkills: ["SQL"],
      yearsOfExperience: null,
    });
    expect(summarizeOutcome(parsed, false)).toEqual({ status: "unavailable", reason: "not_stored" });
    expect(summarizeOutcome({ status: "failed", source: null, failureReason: "no_text", profile: EMPTY_RESUME_PROFILE }, true)).toEqual({
      status: "failed",
      reason: "no_text",
    });
  });

  it("tells the reader the real reason while storing one the column allows", () => {
    // The column's CHECK still holds only no_text/scanned_pdf/parse_error (widening it is owed), so the stored copy is
    // folded back while the response keeps the honest reason. If these two ever silently agree on parse_error the
    // reader is back to being told the parse failed at a file we read perfectly.
    for (const reason of ["not_a_resume", "garbled_text"] as const) {
      const outcome = { status: "failed" as const, source: null, failureReason: reason, profile: EMPTY_RESUME_PROFILE };
      expect(summarizeOutcome(outcome, true)).toEqual({ status: "failed", reason });
      expect(storedFailureReason(reason)).toBe("parse_error");
    }
    expect(storedFailureReason("scanned_pdf")).toBe("scanned_pdf");
  });
});

describe("extractTimeline rejects responsibility lines as titles (TCS layout)", () => {
  const TCS = [
    "Experience",
    "Tata Consultancy Services",
    "Systems Engineer",
    "Jun 2019 - Dec 2021",
    "Key responsibilities included:",
    "Worked on the billing module and the reporting dashboards.",
    "Senior Analyst - Infosys Mar 2022 - Present",
    "Responsibilities:",
    "- Built dashboards for the finance team",
    "Jan 2018 - May 2019",
  ];
  it("keeps real titles and never uses 'Key responsibilities included:'", () => {
    const { titles } = extractTimeline(TCS, NOW);
    expect(titles).toContain("Systems Engineer");
    expect(titles).toContain("Senior Analyst");
    expect(titles.join("|")).not.toMatch(/responsibilit|included|Built dashboards/i);
  });
  it("pushes nothing when the lines above the date are not titles", () => {
    const { titles, ranges } = extractTimeline(
      ["Experience", "Key responsibilities included:", "worked on reports for clients.", "Jan 2018 - May 2019"],
      NOW
    );
    expect(titles).toEqual([]);
    expect(ranges.length).toBe(1);
  });
  it("looks back past a rejected line to the real title", () => {
    const { titles } = extractTimeline(
      ["Business Analyst", "Key responsibilities included:", "Jan 2018 - May 2019"],
      NOW
    );
    expect(titles).toEqual(["Business Analyst"]);
  });
  it("never takes the company line as the title (company / responsibilities / bullet / date)", () => {
    const { titles, ranges } = extractTimeline(
      [
        "Experience",
        "Tata Consultancy Services",
        "Key responsibilities included:",
        "- Maintained the billing platform",
        "Jun 2019 - Dec 2021",
      ],
      NOW
    );
    expect(titles).toEqual([]);
    expect(ranges.length).toBe(1);
  });
  it("prefers the role-word line over a company line in the lookback", () => {
    const { titles } = extractTimeline(
      ["Systems Engineer", "Tata Consultancy Services", "Jun 2019 - Dec 2021"],
      NOW
    );
    expect(titles).toEqual(["Systems Engineer"]);
  });
});

describe("location is a place, not a title-cased comma pair (checklist row 34)", () => {
  // Production held 10 resume profiles with five stored locations, and every stored value was a skills, languages,
  // product or employer line, because the shape test accepted any two or three capitalised words. A wrong location
  // feeds location scoring, so it moves jobs in and out of a person's feed without anyone seeing it. Null is the
  // correct answer when no line names a place.
  const header = (loc: string) =>
    ["Pragyan Mishra", "Phone: +91 8144931543", loc, "Skills", "React", "TypeScript"].join("\n");

  it.each([
    "SQL, MS Excel",
    "English, Hindi",
    "Freshrelease, ServiceNow",
    "System Engineer, Tata Consultancy Services",
    "Proveer Consulting, Virtual",
  ])("stores null for the production value %s", (line) => {
    expect(parseResumeProfileRules(header(line), NOW).location).toBeNull();
  });

  it("stores null for an education line the institution guard does not know", () => {
    expect(parseResumeProfileRules(header("B.Tech, Computer Science"), NOW).location).toBeNull();
  });

  it("keeps a genuine city and country", () => {
    expect(parseResumeProfileRules(header("Bangalore, India"), NOW).location).toBe("Bangalore, India");
  });

  it("keeps a genuine one-word city", () => {
    expect(parseResumeProfileRules(header("Bangalore"), NOW).location).toBe("Bangalore");
  });

  it("keeps the real place when a junk comma pair sits above it", () => {
    const text = ["Pragyan Mishra", "SQL, MS Excel", "Bangalore, India", "Skills", "React"].join("\n");
    expect(parseResumeProfileRules(text, NOW).location).toBe("Bangalore, India");
  });

  it("documents the cost: a real city outside the registry stores null rather than a guess", () => {
    expect(parseResumeProfileRules(header("Bhubaneswar, India"), NOW).location).toBeNull();
  });

  it("validates a stored profile on read, so a junk value already in the database reads as null", () => {
    const stored = normalizeStoredProfile({
      jobTitles: [],
      skills: ["SQL"],
      yearsOfExperience: null,
      education: [],
      location: "SQL, MS Excel",
      preferredRoles: [],
    });
    expect(stored?.location).toBeNull();
  });
});

describe("a place line is not a headline (measured profile, 19 Dec 2026)", () => {
  // A stored profile came back with preferredRoles ["Bhubaneswar"], jobTitles [], seniority null, from a resume that
  // parsed. The header block was a bare city line above the country line. The city is not in the registry, so the
  // location scan fell through to the country and took the line above it - the city - as the headline, which
  // rolesFromHeadline then split into a preferred role. A place in someone's roles steers the whole feed.
  const addressBlock = (place: string) =>
    ["MARK ALLEN CARDOS", "CONTACT NO: 0917 123 4567", place, "India", "Skills", "Communication"].join("\n");

  it("does not turn the city above the country line into a preferred role", () => {
    expect(parseResumeProfileRules(addressBlock("Bhubaneswar"), NOW).preferredRoles).toEqual([]);
  });

  it("does not turn a known city above the country line into a preferred role either", () => {
    // The registry hit is not what makes it a place: any city line in that position is part of the address block.
    const p = parseResumeProfileRules(addressBlock("Bangalore"), NOW);
    expect(p.preferredRoles).toEqual([]);
  });

  it("keeps a one-word role as a headline", () => {
    const text = ["Priya Sharma", "Manager", "Bangalore, India", "Skills", "SQL"].join("\n");
    expect(parseResumeProfileRules(text, NOW).preferredRoles).toContain("Manager");
  });

  it("keeps a multi-word headline", () => {
    const text = ["Priya Sharma", "Senior Data Analyst", "Bangalore, India", "Skills", "SQL"].join("\n");
    expect(parseResumeProfileRules(text, NOW).preferredRoles).toContain("Senior Data Analyst");
  });
});

/**
 * The bio-data CV shape (measured file, 19 Dec 2026), built synthetically: the words are not what defeats the parser,
 * the structure is. A "RESUME" title, a name, a two-line address, labelled personal data, an objective, an education
 * table with percentages and year ranges, strengths, hobbies and a declaration. No employer, no job title, no
 * employment dates anywhere in the document.
 */
const BIODATA_CV = [
  "RESUME",
  "",
  "CANDIDATE NAME HERE",
  "Flat 1, Example CHS",
  "Nallasopara [ E ] , Mumbai 401203.",
  "CONTACT NO",
  "EMAIL ID",
  "",
  "Personal Data:",
  "DATE OF BIRTH",
  "15",
  "th",
  "March 1995",
  "NATIONALITY",
  "Indian",
  "GENDER",
  "Female",
  "MARITAL STATUS",
  "Single",
  "LANGUAGES KNOWN",
  "English, Hindi, Marathi",
  "",
  "Objective:",
  "To work in a role where I can use my education and keep learning.",
  "Looking for a first opportunity in a growing organisation.",
  "",
  "Educational Background:",
  "Examination    Board    Year    Percentage",
  "BACHELOR OF COMMERCE    University of Mumbai    2019 - 2021    72%",
  "HSC    Maharashtra Board    2016 - 2018    68%",
  "",
  "Personal Strength:",
  "- P roducing clear written reports",
  "- Hard working",
  "- Quick learner",
  "",
  "Hobbies / Interest:",
  "Reading, m usic",
  "",
  "DECLARATION:",
  "I hereby declare that the above information is true.",
  "Date:    Sign:",
].join("\n");

describe("a bio-data CV is a resume, not 'not a resume' (measured 19 Dec 2026)", () => {
  it("reads the education block under the heading this document uses", () => {
    const p = parseResumeProfileRules(BIODATA_CV, NOW);
    // "Educational Background:" was not a heading the education reader knew, so the whole block was invisible.
    expect(p.education.length).toBe(2);
    expect(p.education[0].degree).toContain("BACHELOR OF COMMERCE");
    expect(p.education[0].year).toBe("2021");
    expect(p.education[1].year).toBe("2018");
  });

  it("carries signal, so the file parses instead of being called not a resume", () => {
    const p = parseResumeProfileRules(BIODATA_CV, NOW);
    // No employer and no dates: the only CV signal this document has is its education.
    expect(p.jobTitles).toEqual([]);
    expect(p.yearsOfExperience).toBeNull();
    expect(p.education.length).toBeGreaterThan(0);
    expect(hasProfileSignal(p)).toBe(true);
  });

  it("does not read the address block or the personal data as roles", () => {
    const p = parseResumeProfileRules(BIODATA_CV, NOW);
    expect(p.preferredRoles).toEqual([]);
    expect(p.jobTitles).toEqual([]);
  });

  it("does not turn the three-line date of birth into a role or a date range", () => {
    // The extractor split the date: the day alone, the ordinal suffix alone, then the month and year. Each fragment is
    // rejected on its own - "15" is all digits and "th" starts lowercase, so neither can be a title, and neither is a
    // date range - which is why no repair is needed here and none is added. What must not happen is a role or a year
    // appearing out of them, and the parse of the whole document proves it does not.
    const p = parseResumeProfileRules(BIODATA_CV, NOW);
    expect(p.yearsOfExperience).toBeNull();
    expect(p.jobTitles).toEqual([]);
    expect(p.preferredRoles).toEqual([]);
  });

  it("repairs a stray space inside a skill word, and only when the join is a skill", () => {
    // The join is anchored to the taxonomy since 21 Dec: "P ython" is repaired because "Python" is a term, and the
    // taxonomy's own spelling is written back. "P roducing", "R studio", "C sharp" and "I think" are left split -
    // joining them invented "Producing", "Rstudio", "Csharp" and "Ithink", strings that match nothing, and the damage
    // was stored rather than repaired. "a lot" and "Hard working" are two words and stay that way.
    expect(cleanSkillItem("P ython")).toBe("Python");
    expect(cleanSkillItem("P roducing")).toBe("P roducing");
    expect(cleanSkillItem("R studio")).toBe("R studio");
    expect(cleanSkillItem("C sharp")).toBe("C sharp");
    expect(cleanSkillItem("Hard working")).toBe("Hard working");
    expect(cleanSkillItem("a lot")).toBe("a lot");
  });
});
