import { describe, expect, it } from "vitest";
import { extractEducationLanguageRequirements as extract, extractorVersion, type EducationLanguageRequirements } from "../educationLanguageRequirements";

const notStated = (r: EducationLanguageRequirements) => {
  expect(r.educationStatus).toBe("not_stated");
  expect(r.languageStatus).toBe("not_stated");
  expect([r.education, r.languages, r.ambiguous, r.conflicts]).toEqual([[], [], [], []]);
};

describe("extractEducationLanguageRequirements (offline, unwired)", () => {
  it("extracts an explicit degree requirement with its evidence", () => {
    const r = extract("Requirements\n- Bachelor's degree required\n- 3+ years of TypeScript");
    expect(r.educationStatus).toBe("stated");
    expect(r.education).toEqual([
      { levels: ["bachelor"], field: null, orEquivalent: false, bucket: "required", evidence: { sourceText: "Bachelor's degree required", provenance: "requirements_section" } },
    ]);
  });

  it("extracts an explicit field of study, and keeps 'or equivalent'", () => {
    const r = extract("Education\n- BS in Computer Science or equivalent experience\n- Bachelor of Science in Electrical Engineering");
    expect(r.education.map((e) => [e.levels, e.field, e.orEquivalent])).toEqual([
      [["bachelor"], "Computer Science", true],
      [["bachelor"], "Electrical Engineering", false],
    ]);
    expect(r.education[0].evidence).toEqual({ sourceText: "BS in Computer Science or equivalent experience", provenance: "education_section" });
  });

  it("keeps required and preferred education separate", () => {
    const r = extract("Minimum Qualifications\n- Bachelor's degree in Statistics\nPreferred Qualifications\n- Master's degree in Statistics\n- PhD");
    expect(r.education.map((e) => [e.bucket, e.levels])).toEqual([
      ["required", ["bachelor"]],
      ["preferred", ["master"]],
      ["preferred", ["doctorate"]],
    ]);
    expect(r.conflicts).toEqual([]); // one required level, so nothing disagrees
  });

  it("reads alternatives as 'any of', and an education-section cue sets the bucket", () => {
    const r = extract("Education\n- BS/MS in Computer Science\n- MBA preferred\n- High school diploma");
    expect(r.education.map((e) => [e.levels, e.bucket])).toEqual([
      [["bachelor", "master"], "unspecified"],
      [["master"], "preferred"],
      [["high_school"], "unspecified"],
    ]);
  });

  it("extracts explicit languages and proficiency", () => {
    const r = extract("Languages\n- English (fluent)\n- German B2 required\nPreferred Qualifications\n- Conversational Spanish");
    expect(r.languageStatus).toBe("stated");
    expect(r.languages).toEqual([
      { language: "English", proficiency: "fluent", bucket: "unspecified", evidence: { sourceText: "English (fluent)", provenance: "languages_section" } },
      { language: "German", proficiency: "B2", bucket: "required", evidence: { sourceText: "German B2 required", provenance: "languages_section" } },
      { language: "Spanish", proficiency: "Conversational", bucket: "preferred", evidence: { sourceText: "Conversational Spanish", provenance: "preferred_section" } },
    ]);
    expect(r.education).toEqual([]);
    expect(r.educationStatus).toBe("not_stated");
  });

  it("returns not-stated, not no-requirement, when no education or language section exists", () => {
    for (const description of [null, "", "We build tools.", "Requirements\n- 5 years of Go\n- Kubernetes"]) {
      const r = extract(description);
      expect(r.extractorVersion).toBe(extractorVersion);
      notStated(r);
    }
  });

  it("adds nothing from responsibilities, company, benefits or prose", () => {
    notStated(
      extract(
        [
          "About us",
          "Founded by PhD researchers, our Berlin team speaks German and English daily. A bachelor's degree is required.",
          "Responsibilities",
          "- Mentor engineers with a Master's degree in Physics",
          "- Speak fluent French with clients in Paris",
          "Benefits",
          "- Tuition support for your MBA and Spanish lessons",
        ].join("\n"),
      ),
    );
  });

  it("preserves ambiguous wording as ambiguous, with its source text", () => {
    const r = extract(
      "Education\n- Bachelor's degree required, Master's preferred\n- Bachelor's and Master's degree\n- Or equivalent experience.\n- No degree required\nLanguages\n- Fluent English and Spanish",
    );
    expect(r.education).toEqual([]);
    expect(r.ambiguous.map((a) => [a.domain, a.reason, a.sourceText])).toEqual([
      ["education", "mixed_cues", "Bachelor's degree required, Master's preferred"],
      ["education", "levels_not_alternatives", "Bachelor's and Master's degree"],
      ["education", "unrecognized", "Or equivalent experience."],
      ["education", "negated", "No degree required"],
      ["language", "proficiency_unclear", "Fluent English and Spanish"],
    ]);
    // Both languages are stated, but the shared proficiency is not attributed to either.
    expect(r.languages.map((l) => [l.language, l.proficiency])).toEqual([["English", null], ["Spanish", null]]);
    expect(r.educationStatus).toBe("stated"); // ambiguous is still "the post says something"
  });

  it("does not collapse conflicting requirements", () => {
    const r = extract("Education\n- Bachelor's degree required\nRequirements\n- Master's degree in Finance\nLanguages\n- Native English\n- English B1");
    expect(r.education.map((e) => e.levels)).toEqual([["bachelor"], ["master"]]);
    expect(r.languages.map((l) => l.proficiency)).toEqual(["Native", "B1"]);
    expect(r.conflicts.map((c) => [c.domain, c.evidence.map((e) => e.sourceText)])).toEqual([
      ["education", ["Bachelor's degree required", "Master's degree in Finance"]],
      ["language", ["Native English", "English B1"]],
    ]);
  });

  it("includes the extractor version in every result", () => {
    expect(extractorVersion).toBe("education-language-requirements-v1");
    expect(extract("Education\n- PhD").extractorVersion).toBe("education-language-requirements-v1");
    expect(extract(null).extractorVersion).toBe("education-language-requirements-v1");
  });

  it("ignores non-degree and non-language look-alikes in requirement lists", () => {
    const r = extract("Requirements\n- Advanced MS Office skills\n- Certified Scrum Master\n- Experience with Spanish-speaking markets\n- Java and Swift");
    notStated(r);
  });

  describe("a language name used as a subject modifier is not a language requirement", () => {
    it("does not report German tax law or German GAAP as German", () => {
      for (const bullet of ["Knowledge of German tax law", "Advanced understanding of German tax law", "Experience with German GAAP", "Proficient in German GAAP reporting"]) {
        const r = extract(`Requirements\n- ${bullet}`);
        expect(r.languages, bullet).toEqual([]);
      }
    });

    it("keeps 'Working knowledge of German GAAP' as ambiguous evidence, not fluency", () => {
      const r = extract("Requirements\n- Working knowledge of German GAAP");
      expect(r.languages).toEqual([]);
      expect(r.ambiguous).toEqual([{ domain: "language", reason: "language_as_modifier", mentions: ["German"], sourceText: "Working knowledge of German GAAP", provenance: "requirements_section" }]);
      expect(r.languageStatus).toBe("stated"); // the post says something; we just can't classify it
    });

    it("does not report any member of a language chain that shares a domain-noun modifier", () => {
      const cases: [string, string[]][] = [
        ["Basic understanding of English and German tax law required", ["English", "German"]],
        ["Working knowledge of English and German GAAP required", ["English", "German"]],
        ["Fluency in English and German tax law required", ["English", "German"]],
        ["Knowledge of spoken English and German tax law", ["English", "German"]],
        ["German and French labour law communication required", ["German", "French"]],
      ];
      for (const [bullet, mentions] of cases) {
        const r = extract(`Requirements\n- ${bullet}`);
        expect(r.languages, bullet).toEqual([]);
        expect(r.ambiguous, bullet).toEqual([{ domain: "language", reason: "language_as_modifier", mentions, sourceText: bullet, provenance: "requirements_section" }]);
      }
    });

    it("still reads a real language chain from what follows its last member", () => {
      const both = extract("Requirements\n- Fluent in German and English required");
      expect(both.languages.map((l) => [l.language, l.evidence.sourceText])).toEqual([
        ["German", "Fluent in German and English required"],
        ["English", "Fluent in German and English required"],
      ]);
      const three = extract("Requirements\n- English German or French speakers welcome");
      expect(three.languages.map((l) => [l.language, l.evidence])).toEqual(
        ["English", "German", "French"].map((language) => [language, { sourceText: "English German or French speakers welcome", provenance: "requirements_section" }]),
      );
      expect([both.ambiguous.filter((a) => a.reason === "language_as_modifier"), three.ambiguous]).toEqual([[], []]);
    });

    it("distributes a hyphenated language compound over the whole chain", () => {
      const bullet = "Experience with English and German-speaking clients required";
      const r = extract(`Requirements\n- ${bullet}`);
      expect(r.languages).toEqual([]);
      expect(r.ambiguous).toEqual([{ domain: "language", reason: "language_as_modifier", mentions: ["English", "German"], sourceText: bullet, provenance: "requirements_section" }]);
    });

    it("keeps a lone '-speaking' compound out entirely, and leaves the 'German or English required' miss unchanged", () => {
      notStated(extract("Requirements\n- Experience with Spanish-speaking clients"));
      // Documented conservative miss: no proficiency or language word, so the bullet is not a language candidate.
      notStated(extract("Requirements\n- German or English required"));
    });

    it("negative control: stating English, or dropping German, in the distributed compound case fails", () => {
      const bullet = "Experience with English and German-speaking clients required";
      const check = (r: EducationLanguageRequirements) => {
        expect(r.languages).toEqual([]);
        expect(r.ambiguous.flatMap((a) => a.mentions ?? [])).toEqual(["English", "German"]);
      };
      const real = extract(`Requirements\n- ${bullet}`);
      check(real);
      const evidence = { sourceText: bullet, provenance: "requirements_section" as const };
      expect(() => check({ ...real, languages: [{ language: "English", proficiency: null, bucket: "required", evidence }] })).toThrow();
      expect(() => check({ ...real, ambiguous: [{ domain: "language", reason: "language_as_modifier", mentions: ["English"], ...evidence }] })).toThrow();
    });

    it("negative control: an output reporting a chained tax law / GAAP / labour law / communication phrase as a language fails", () => {
      const noLanguage = (r: EducationLanguageRequirements) => expect(r.languages).toEqual([]);
      for (const bullet of ["Basic understanding of English and German tax law required", "Working knowledge of English and German GAAP required", "German and French labour law communication required"]) {
        const real = extract(`Requirements\n- ${bullet}`);
        noLanguage(real);
        const wrong = { ...real, languages: [{ language: "English", proficiency: "Fluency", bucket: "required" as const, evidence: { sourceText: bullet, provenance: "requirements_section" as const } }] };
        expect(() => noLanguage(wrong)).toThrow();
      }
    });

    it("still detects real German language requirements, with evidence", () => {
      const cases: [string, string][] = [
        ["Fluent in German", "Fluent"],
        ["German B2", "B2"],
        ["Native German speaker", "Native"],
        ["Basic knowledge of German", "Basic"],
      ];
      for (const [bullet, proficiency] of cases) {
        const r = extract(`Requirements\n- ${bullet}`);
        expect(r.languages, bullet).toEqual([{ language: "German", proficiency, bucket: "required", evidence: { sourceText: bullet, provenance: "requirements_section" } }]);
        expect(r.ambiguous, bullet).toEqual([]);
      }
    });

    it("negative control: an output reporting German GAAP or tax law as German fluency fails the check", () => {
      const noGerman = (r: EducationLanguageRequirements) => expect(r.languages.some((l) => l.language === "German")).toBe(false);
      for (const bullet of ["Working knowledge of German GAAP", "Advanced understanding of German tax law"]) {
        const real = extract(`Requirements\n- ${bullet}`);
        noGerman(real);
        const wrong = { ...real, languages: [{ language: "German", proficiency: "Working knowledge", bucket: "required" as const, evidence: { sourceText: bullet, provenance: "requirements_section" as const } }] };
        expect(() => noGerman(wrong)).toThrow();
      }
    });
  });

  it("negative control: an output that infers an unstated degree or language fails the not-stated check", () => {
    const hinted = "Senior Data Scientist (PhD)\nOur Munich office works in German.\nRequirements\n- 7+ years of Python";
    const real = extract(hinted);
    notStated(real);
    const inferredDegree = { ...real, educationStatus: "stated" as const, education: [{ levels: ["doctorate" as const], field: null, orEquivalent: false, bucket: "required" as const, evidence: { sourceText: "Senior Data Scientist (PhD)", provenance: "requirements_section" as const } }] };
    const inferredLanguage = { ...real, languageStatus: "stated" as const, languages: [{ language: "German", proficiency: null, bucket: "required" as const, evidence: { sourceText: "Our Munich office works in German.", provenance: "requirements_section" as const } }] };
    expect(() => notStated(inferredDegree)).toThrow();
    expect(() => notStated(inferredLanguage)).toThrow();
  });
});
