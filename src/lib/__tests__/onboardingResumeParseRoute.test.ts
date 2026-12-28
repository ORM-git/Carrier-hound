/**
 * POST /api/onboarding/resume end to end with real text extraction and parsing:
 * the upload is stored, then parsed into public.onboarding_resume_profiles, and every
 * parse failure still returns 200 so the user can continue.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";

const state = vi.hoisted(() => ({
  admin: null as any,
  executeAiCore: null as any,
}));

vi.mock("@/lib/ai/serviceHandler", () => ({
  // The upload route's rate-limit seam reads these three from the same module (src/lib/onboarding/uploadRateLimit.ts,
  // 28 Dec 2026): `getRuntimeEnv` for the timeout override, the constant for its default, and `checkRateLimit` for the
  // local counter it falls back to. A mock that names none of them leaves the seam calling an undefined function and
  // reading an undefined timeout, so the route answers 500 on every path.
  getRuntimeEnv: (name: string, env?: Record<string, any>) => (env && env[name]) ?? process.env[name],
  AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT: 2000,
  checkRateLimit: () => ({ allowed: true, retryAfter: 0, currentCount: 1 }),
  getSupabaseAdminClient: vi.fn(() => state.admin),
  getClientIpFromRequest: (req: Request) => req.headers.get("cf-connecting-ip") || "anonymous-client",
  executeAiCore: (...args: unknown[]) => state.executeAiCore(...args),
}));
vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: vi.fn(() => undefined),
}));

import { POST } from "@/app/api/onboarding/resume/route";
import { RESUME_MIME } from "@/lib/onboarding/step2Resume";

const FLAG = "NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED";
const USER_ID = "11111111-2222-3333-4444-555555555555";
const FIX = path.join(process.cwd(), "tests/fixtures/onboarding-resume");
const fixture = (name: string) => new Uint8Array(fs.readFileSync(path.join(FIX, name)));

function makeAdmin(opts: { profileUpsertError?: any } = {}) {
  const tables: Record<string, Map<string, any>> = {
    onboarding_resume_uploads: new Map(),
    onboarding_resume_profiles: new Map(),
    candidate_profiles: new Map(),
  };
  const admin = {
    tables,
    auth: {
      getUser: vi.fn(async (t: string) =>
        t === "good" ? { data: { user: { id: USER_ID } }, error: null } : { data: { user: null }, error: { message: "bad" } }
      ),
    },
    from: vi.fn((table: string) => ({
      select: () => ({
        eq: (_c: string, id: string) => ({
          maybeSingle: async () => ({ data: tables[table]?.get(id) ?? null, error: null }),
        }),
      }),
      upsert: async (row: any) => {
        if (table === "onboarding_resume_profiles" && opts.profileUpsertError) return { error: opts.profileUpsertError };
        tables[table].set(row.user_id, { ...row });
        return { error: null };
      },
    })),
    storage: {
      from: () => ({
        upload: vi.fn(async () => ({ error: null })),
        remove: vi.fn(async () => ({ error: null })),
      }),
    },
    rpc: vi.fn(async (fn: string, args: any) => {
      if (fn === "save_onboarding_resume_profile") {
        if (opts.profileUpsertError) return { data: null, error: opts.profileUpsertError };
        const pointer = tables.onboarding_resume_uploads.get(args.p_user_id);
        if (pointer?.storage_path !== args.p_storage_path) return { data: false, error: null };
        tables.onboarding_resume_profiles.set(args.p_user_id, {
          user_id: args.p_user_id,
          source_storage_path: args.p_storage_path,
          parse_status: args.p_parse_status,
          parse_source: args.p_parse_source,
          failure_reason: args.p_failure_reason,
          profile: args.p_profile,
        });
        return { data: true, error: null };
      }
      if (fn === "find_orphan_onboarding_resumes") return { data: [], error: null };
      return { data: null, error: { message: "unknown rpc" } };
    }),
  };
  return admin;
}

function uploadRequest(bytes: Uint8Array, name: string, type: string, token = "good") {
  const form = new FormData();
  form.append("file", new File([bytes as unknown as BlobPart], name, { type }));
  return new Request("https://app.test/api/onboarding/resume", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": "203.0.113.9" },
    body: form,
  });
}

vi.mock("@/lib/api/sharedRateLimit", () => ({
  checkSharedRateLimitStrict: vi.fn(async () => ({ allowed: true, retryAfter: 0, source: "shared" })),
}));

beforeEach(() => {
  process.env[FLAG] = "true";
  state.admin = makeAdmin();
  state.executeAiCore = vi.fn(async () => ({ statusCode: 403, body: { code: "PRO_REQUIRED" } }));
});
afterEach(() => {
  delete process.env[FLAG];
});

describe("POST /api/onboarding/resume parses the upload for ranking", () => {
  it("LinkedIn 'Save to PDF' export: stored, parsed by rules (non-Pro), saved privately for the owner", async () => {
    const res = await POST(uploadRequest(fixture("linkedin-style.pdf"), "Profile.pdf", RESUME_MIME.pdf));
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.parse).toMatchObject({ status: "parsed", source: "rules", jobTitle: "Senior Data Analyst" });
    expect(body.parse.topSkills).toEqual(["Python", "SQL", "Tableau"]);

    const pointer = state.admin.tables.onboarding_resume_uploads.get(USER_ID);
    const row = state.admin.tables.onboarding_resume_profiles.get(USER_ID);
    expect(row).toMatchObject({ user_id: USER_ID, parse_status: "parsed", parse_source: "rules", source_storage_path: pointer.storage_path });
    expect(row.profile.jobTitles).toEqual(["Senior Data Analyst", "Data Analyst"]);
    expect(row.profile.location).toBe("Bengaluru, Karnataka, India");
    // No raw text and no contact data are stored
    expect(JSON.stringify(row)).not.toMatch(/Priya|linkedin\.com|rawText/);
  });

  it("goes through the existing AI pipeline with the user's token and IP, and uses its result on 200", async () => {
    state.executeAiCore = vi.fn(async () => ({
      statusCode: 200,
      body: { success: true, result: { skills: ["React", "Storybook"], experience: [{ role: "Frontend Engineer", startDate: "Jan 2020", endDate: "Present" }] } },
    }));
    const res = await POST(uploadRequest(fixture("resume.docx"), "cv.docx", RESUME_MIME.docx));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.parse).toMatchObject({ status: "parsed", source: "ai" });
    const [ip, auth, payload] = state.executeAiCore.mock.calls[0];
    expect(ip).toBe("203.0.113.9");
    expect(auth).toBe("Bearer good");
    expect(payload).toMatchObject({ operation: "resume_extraction" });
    expect(state.admin.tables.onboarding_resume_profiles.get(USER_ID).profile.skills).toContain("Storybook");
  });

  it("rejects a DOCX zip bomb (declared 200 bytes, inflates to 60 MB) with 400 and stores nothing", async () => {
    const { buildDeflatedZip } = await import("./resumeZipTestUtil");
    const bomb = buildDeflatedZip([{ name: "word/document.xml", data: new Uint8Array(60 * 1024 * 1024), declaredSize: 200 }]);
    const res = await POST(uploadRequest(bomb, "cv.docx", RESUME_MIME.docx));
    expect(res.status).toBe(400);
    expect(state.executeAiCore).not.toHaveBeenCalled();
    expect(state.admin.tables.onboarding_resume_profiles.get(USER_ID)).toBeUndefined();
  });

  it("rejects a file name with a NUL byte or a bidi override with 400", async () => {
    for (const name of ["a.exe\0.pdf", "cv\u202Efdp.pdf"]) {
      const res = await POST(uploadRequest(fixture("linkedin-style.pdf"), name, RESUME_MIME.pdf));
      expect(res.status, name).toBe(400);
    }
    expect(state.executeAiCore).not.toHaveBeenCalled();
  });

  it("scanned PDF: upload still succeeds (200), failure saved with reason, AI never called", async () => {
    const res = await POST(uploadRequest(fixture("scanned.pdf"), "scan.pdf", RESUME_MIME.pdf));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.parse).toEqual({ status: "failed", reason: "scanned_pdf" });
    expect(state.admin.tables.onboarding_resume_profiles.get(USER_ID)).toMatchObject({ parse_status: "failed", failure_reason: "scanned_pdf" });
    expect(state.executeAiCore).not.toHaveBeenCalled();
  });

  it("empty-text PDF: 200 with parse failed/no_text", async () => {
    const res = await POST(uploadRequest(new TextEncoder().encode("%PDF-1.7\n%%EOF"), "empty.pdf", RESUME_MIME.pdf));
    expect(res.status).toBe(200);
    expect((await res.json()).parse).toEqual({ status: "failed", reason: "no_text" });
  });

  it("profile save fails (e.g. migration not applied yet): upload still 200, parse 'unavailable'", async () => {
    state.admin = makeAdmin({ profileUpsertError: { code: "42P01", message: 'relation "onboarding_resume_profiles" does not exist' } });
    const res = await POST(uploadRequest(fixture("resume.docx"), "cv.docx", RESUME_MIME.docx));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.parse).toEqual({ status: "unavailable", reason: "not_stored" });
    expect(state.admin.tables.onboarding_resume_uploads.get(USER_ID)).toBeTruthy();
  });

  it("AI throwing never breaks the upload", async () => {
    state.executeAiCore = vi.fn(async () => {
      throw new Error("provider down");
    });
    const res = await POST(uploadRequest(fixture("resume.docx"), "cv.docx", RESUME_MIME.docx));
    expect(res.status).toBe(200);
    expect((await res.json()).parse).toMatchObject({ status: "parsed", source: "rules" });
  });

  it("flag off: 503 before any parse or write (Step 2 kill switch unchanged)", async () => {
    process.env[FLAG] = "false";
    const res = await POST(uploadRequest(fixture("resume.docx"), "cv.docx", RESUME_MIME.docx));
    expect(res.status).toBe(503);
    expect(state.admin.tables.onboarding_resume_profiles.size).toBe(0);
    expect(state.executeAiCore).not.toHaveBeenCalled();
  });

  it("bad token: 401 and nothing parsed", async () => {
    const res = await POST(uploadRequest(fixture("resume.docx"), "cv.docx", RESUME_MIME.docx, "bad"));
    expect(res.status).toBe(401);
    expect(state.admin.tables.onboarding_resume_profiles.size).toBe(0);
  });
});

// End to end: a document that carries contact details must land them in candidate_profiles, through the
// route, with the ranking row still contact-free. The bundled fixtures carry no email or phone, so this one
// builds a DOCX in memory - the only way to assert the route-to-writer link rather than the writer alone.
describe("the onboarding door stores the reader's contact in candidate_profiles", () => {
  const docxWith = async (text: string) => {
    const { zipSync, strToU8 } = await import("fflate");
    const body = text.split("\n").map((line) => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`).join("");
    const files: Record<string, Uint8Array> = {
      "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
      "_rels/.rels": strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      "word/document.xml": strToU8(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
    };
    return new Uint8Array(zipSync(files));
  };

  it("a parsed phone and email land in candidate_profiles, and the ranking row stays contact-free", async () => {
    const bytes = await docxWith([
      "Ravi Kumar",
      "ravi.kumar@example.com | +91 98765 43210 | Pune, India",
      "Senior Backend Engineer",
      "Skills: Python, SQL, AWS",
      "Experience: Senior Backend Engineer at Acme 2020 - 2024",
    ].join("\n"));
    const res = await POST(uploadRequest(bytes, "Ravi.docx", RESUME_MIME.docx));
    expect(res.status).toBe(200);
    const contact = state.admin.tables.candidate_profiles.get(USER_ID);
    expect(contact).toBeTruthy();
    expect(contact.email).toBe("ravi.kumar@example.com");
    expect(String(contact.phone).replace(/\D/g, "")).toContain("9876543210");
    expect(Object.keys(contact).sort()).toEqual(["email", "phone", "updated_at", "user_id"]);
    const row = state.admin.tables.onboarding_resume_profiles.get(USER_ID);
    expect(JSON.stringify(row.profile)).not.toMatch(/@|98765/i);
  });

  it("never overwrites contact the reader already has", async () => {
    state.admin.tables.candidate_profiles.set(USER_ID, {
      user_id: USER_ID, email: "kept@example.com", phone: "+91 90000 00000", confirmed_at: null,
    });
    const bytes = await docxWith("Ravi Kumar\nravi.kumar@example.com | +91 98765 43210\nSenior Backend Engineer\nSkills: Python");
    await POST(uploadRequest(bytes, "Ravi.docx", RESUME_MIME.docx));
    const contact = state.admin.tables.candidate_profiles.get(USER_ID);
    expect(contact.email).toBe("kept@example.com");
    expect(contact.phone).toBe("+91 90000 00000");
  });
});
