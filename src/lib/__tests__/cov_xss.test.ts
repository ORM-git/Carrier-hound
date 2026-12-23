import { describe, expect, it } from "vitest";
import {
  buildCoverLetterDocHtml,
  escapeHtml,
  sanitizeCandidateProfile,
  sanitizeDownloadFilename,
  sanitizeExternalUrl,
  sanitizeInternalPath,
  sanitizeJobRecord,
  sanitizeTrackerApplicationRecord,
  stripControlChars,
  stripHtmlAndExecutableMarkup,
} from "../security/xss";
import type { CandidateProfile } from "../resume/types";

describe("cov: security/xss text helpers", () => {
  it("return empty string for null, undefined, empty and non-string input", () => {
    for (const fn of [stripControlChars, escapeHtml, stripHtmlAndExecutableMarkup]) {
      expect(fn(null)).toBe("");
      expect(fn(undefined)).toBe("");
      expect(fn("")).toBe("");
      expect(fn(42 as unknown as string)).toBe("");
    }
  });

  it("stripControlChars keeps tab/newline/CR and drops other control chars", () => {
    expect(stripControlChars("a\x00b\x07c\x7Fd\te\nf\rg")).toBe("abcd\te\nf\rg");
  });

  it("escapeHtml escapes all five special characters, ampersand first", () => {
    expect(escapeHtml(`<a href="x">Tom & Jerry's</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/a&gt;"
    );
    expect(escapeHtml("&lt;")).toBe("&amp;lt;");
  });

  it("stripHtmlAndExecutableMarkup removes script/style blocks with their content and all tags", () => {
    expect(stripHtmlAndExecutableMarkup("Hi<script>alert(1)</script> there")).toBe("Hi there");
    expect(stripHtmlAndExecutableMarkup("<style>b{}</style><b>Bold</b> text")).toBe("Bold text");
    expect(stripHtmlAndExecutableMarkup('<img src=x onerror="alert(1)">Engineer')).toBe("Engineer");
    expect(stripHtmlAndExecutableMarkup("<iframe src=evil></iframe>ok")).toBe("ok");
  });

  it("stripHtmlAndExecutableMarkup removes dangerous schemes and inline handlers in plain text", () => {
    // The scheme match stops at ")", so a harmless ")" residue is left (pinned).
    expect(stripHtmlAndExecutableMarkup("see javascript:alert(1) now")).toBe("see ) now");
    expect(stripHtmlAndExecutableMarkup('x onclick="steal()" y')).toBe("x  y");
  });

  it("stripHtmlAndExecutableMarkup leaves ordinary text alone", () => {
    expect(stripHtmlAndExecutableMarkup("Senior Engineer, 5+ years (C++ / Go)")).toBe(
      "Senior Engineer, 5+ years (C++ / Go)"
    );
  });

  it("PINNED: plain-text `on<word>=` phrases are stripped as if they were handlers", () => {
    expect(stripHtmlAndExecutableMarkup("ongoing=true")).toBe("");
  });
});

describe("cov: security/xss URL and path helpers", () => {
  it("sanitizeExternalUrl allows http, https and mailto only", () => {
    expect(sanitizeExternalUrl("https://jobs.example.com/apply?id=1")).toBe("https://jobs.example.com/apply?id=1");
    expect(sanitizeExternalUrl("http://example.com")).toBe("http://example.com/");
    expect(sanitizeExternalUrl("mailto:hr@example.com")).toBe("mailto:hr@example.com");
  });

  it("sanitizeExternalUrl rejects dangerous, relative, empty and malformed values", () => {
    for (const raw of [
      null,
      undefined,
      "",
      "#",
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "java\tscript:alert(1)",
      "data:text/html,<b>x</b>",
      "vbscript:msgbox",
      "file:///etc/passwd",
      "//evil.com/x",
      "\\\\evil\\share",
      "/relative/path",
      "not a url",
    ]) {
      expect(sanitizeExternalUrl(raw)).toBeNull();
    }
  });

  it("sanitizeExternalUrl removes embedded whitespace and control characters before parsing", () => {
    expect(sanitizeExternalUrl("  https://exa mple.com/a\n ")).toBe("https://example.com/a");
  });

  it("sanitizeInternalPath accepts single-slash paths and falls back to / otherwise", () => {
    expect(sanitizeInternalPath("/jobs/123")).toBe("/jobs/123");
    for (const raw of [null, "", "jobs", "//evil.com", "/\\evil", "https://x.com/", "/a b", "/a\"b"]) {
      expect(sanitizeInternalPath(raw)).toBe("/");
    }
  });

  it("sanitizeInternalPath strips markup before checking", () => {
    expect(sanitizeInternalPath("/jobs<script>x</script>")).toBe("/jobs");
  });

  it("sanitizeDownloadFilename neutralises markup, traversal and reserved characters", () => {
    // PINNED: a name that is only markup leaves a dot-file name.
    expect(sanitizeDownloadFilename("<img src=x onerror=alert(1)>.pdf")).toBe(".pdf");
    expect(sanitizeDownloadFilename("../../etc/passwd")).toBe("etc_passwd");
    expect(sanitizeDownloadFilename("My Resume: v2?.pdf")).toBe("My_Resume__v2_.pdf");
    expect(sanitizeDownloadFilename(null)).toBe("Document");
    expect(sanitizeDownloadFilename("<>", "Fallback")).toBe("Fallback");
    expect(sanitizeDownloadFilename("a".repeat(150))).toHaveLength(100);
  });
});

describe("cov: security/xss record sanitizers", () => {
  it("sanitizeJobRecord cleans text fields and unsafe apply URLs without mutating input", () => {
    const job = {
      id: 7,
      title: "<b>Dev</b>",
      company: "Acme<script>x</script>",
      skills: ["<i>Go</i>", 5, null],
      applyUrl: "javascript:alert(1)",
      apply_url: "https://ok.example/apply",
    };
    const out = sanitizeJobRecord(job);
    expect(out).toEqual({
      id: 7,
      title: "Dev",
      company: "Acme",
      skills: ["Go", "5", ""],
      applyUrl: "",
      apply_url: "https://ok.example/apply",
    });
    expect(job.title).toBe("<b>Dev</b>");
  });

  it("sanitizeJobRecord does not add apply URL keys that were absent", () => {
    expect(sanitizeJobRecord({ title: "x" })).toEqual({ title: "x" });
  });

  it("sanitizeTrackerApplicationRecord maps an unsafe applyUrl to undefined", () => {
    const out = sanitizeTrackerApplicationRecord({ notes: "<b>n</b>", applyUrl: "data:text/html,x" });
    expect(out).toEqual({ notes: "n", applyUrl: undefined });
  });

  it("record sanitizers pass non-objects through unchanged", () => {
    expect(sanitizeJobRecord(null as unknown as Record<string, unknown>)).toBeNull();
    expect(sanitizeTrackerApplicationRecord(undefined as unknown as Record<string, unknown>)).toBeUndefined();
  });

  it("sanitizeCandidateProfile strips markup in nested arrays and drops emptied entries", () => {
    const profile: CandidateProfile = {
      name: "<b>Ana</b>",
      email: "ana@example.com",
      phone: "1",
      headline: "Dev",
      summary: "<script>x</script>Builds things",
      skills: ["TS", "<script>y</script>"],
      experience: [
        { id: "e1", company: "<i>Co</i>", role: "Eng", startDate: "2020", endDate: "2022", bullets: ["<b>Did</b>", "<br>"] },
      ],
      education: [{ id: "d1", degree: "BSc<br>", institution: "Uni", year: "2019" }],
      certifications: ["<b></b>", "AWS"],
      updatedAt: "2026-01-01",
    };
    const out = sanitizeCandidateProfile(profile);
    expect(out.name).toBe("Ana");
    expect(out.summary).toBe("Builds things");
    expect(out.skills).toEqual(["TS"]);
    expect(out.experience[0]).toMatchObject({ company: "Co", bullets: ["Did"] });
    expect(out.education[0].degree).toBe("BSc");
    expect(out.certifications).toEqual(["AWS"]);
    expect(out.rawText).toBeUndefined();
  });

  it("buildCoverLetterDocHtml escapes company and body and converts newlines", () => {
    const html = buildCoverLetterDocHtml(`A&B "Co"`, "Line 1\nLine <2>\r\nEnd");
    expect(html).toContain("<title>Cover Letter - A&amp;B &quot;Co&quot;</title>");
    // "<2>" is not a tag (tags start with a letter), so it is escaped rather than stripped.
    expect(html).toContain("<body>Line 1<br>Line &lt;2&gt;<br>End</body>");
    expect(buildCoverLetterDocHtml("", "")).toContain("Cover Letter - Company");
  });
});
