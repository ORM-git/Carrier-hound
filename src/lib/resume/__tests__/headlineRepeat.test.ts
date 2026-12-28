import { describe, expect, it } from "vitest";
import { headlineRepeatsSummary, resolveResumeHeadline, splitSummarySentences } from "../summaryUnion";

// Row 535, headline half: the model's headline must not repeat a sentence of the summary.
const THREE = "Backend engineer with eight years on payments. Led the migration to a service mesh. Comfortable owning on-call.";

describe("the model's headline does not repeat a sentence of the summary", () => {
  it("falls back to the parsed headline when the model's headline carries two sentences of a three-sentence summary", () => {
    const ai = "Backend engineer with eight years on payments. Led the migration to a service mesh.";
    expect(resolveResumeHeadline("Backend engineer", ai, THREE)).toBe("Backend engineer");
  });

  it("keeps the model's headline when only part of a sentence matches, because a stop inside a sentence is not an edge", () => {
    // "Backend engineer with eight years on payments." is a summary sentence; the model's headline is a different one.
    const ai = "Payments platform owner";
    expect(resolveResumeHeadline("Backend engineer", ai, THREE)).toBe("Payments platform owner");
  });

  it("matches a sentence that a line break separates", () => {
    const summary = "Backend engineer with eight years on payments.\nLed the migration to a service mesh.";
    const ai = "Led the migration to a service mesh.";
    expect(headlineRepeatsSummary(ai, summary), "a line-separated sentence was not seen as a repeat").toBe(true);
    expect(resolveResumeHeadline("Backend engineer", ai, summary)).toBe("Backend engineer");
  });

  it("keeps the role when an abbreviation looks like a sentence edge", () => {
    const summary = "Backend engineer at Acme Inc. with four years on payments.";
    const ai = "Backend engineer at Acme Inc.";
    expect(splitSummarySentences(summary), "the abbreviation split the summary sentence").toHaveLength(1);
    // The summary is one sentence and the headline is only its opening words, so the headline is not a whole sentence of
    // the summary: it is kept. This is the ruling's own example - "Backend engineer at Acme Inc." is kept against a
    // summary reading "Backend engineer at Acme Inc. with four years".
    expect(headlineRepeatsSummary(ai, summary), "an abbreviation split the sentence and made the role a repeat").toBe(false);
    expect(resolveResumeHeadline("Backend engineer", ai, summary)).toBe(ai);
  });

  it("leaves the headline empty only when the parsed headline is itself a repeat", () => {
    const ai = "Led the migration to a service mesh.";
    // parsed is a repeat too -> nothing honest left to print
    expect(resolveResumeHeadline("Led the migration to a service mesh.", ai, THREE)).toBe("");
    // parsed is not a repeat -> the card always has a headline
    expect(resolveResumeHeadline("Backend engineer", ai, THREE)).toBe("Backend engineer");
  });

  it("uses the model's headline when it repeats nothing", () => {
    expect(resolveResumeHeadline("Backend engineer", "Staff engineer, payments", THREE)).toBe("Staff engineer, payments");
    expect(resolveResumeHeadline("Backend engineer", "", THREE)).toBe("Backend engineer");
  });
});
