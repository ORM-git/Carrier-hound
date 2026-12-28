import { describe, expect, it } from "vitest";
import { mergeResumeSummary, splitSummarySentences } from "../summaryUnion";
import { AI_FIELD_LENGTH_CAPS } from "@/lib/ai/security";

// Row 535: the AI's summary adds to the parser's, it does not replace it.
const PARSED = "Backend engineer with eight years building payment systems. Led the migration to a service mesh at Acme.";
const MODEL = "Backend engineer with eight years building payment systems. Comfortable owning on-call for a payments platform.";

describe("the model's summary adds to the parser's, it does not replace it", () => {
  it("keeps every parser sentence and adds the model's text", () => {
    const merged = mergeResumeSummary(PARSED, MODEL);
    for (const sentence of splitSummarySentences(PARSED)) {
      expect(merged, "a parser sentence was lost").toContain(sentence);
    }
    expect(merged, "the model's own sentence was dropped").toContain("Comfortable owning on-call for a payments platform.");
    // The parser's sentences come first, in their own order.
    expect(merged.indexOf("Led the migration")).toBeLessThan(merged.indexOf("Comfortable owning on-call"));
  });

  it("leaves the parser's summary untouched when the model returns nothing usable", () => {
    expect(mergeResumeSummary(PARSED, "")).toBe(PARSED);
    expect(mergeResumeSummary(PARSED, "   ")).toBe(PARSED);
    expect(mergeResumeSummary(PARSED, null)).toBe(PARSED);
  });

  it("uses the model's summary when the parser found none", () => {
    expect(mergeResumeSummary("", MODEL)).toContain("Comfortable owning on-call for a payments platform.");
    expect(mergeResumeSummary(null, "Sole sentence from the model.")).toBe("Sole sentence from the model.");
  });

  it("names a repeated sentence once", () => {
    const merged = mergeResumeSummary(PARSED, "Led the migration to a service mesh at Acme. Adds on-call ownership.");
    const occurrences = merged.split("Led the migration to a service mesh at Acme.").length - 1;
    expect(occurrences, "the repeat appears twice").toBe(1);
    expect(merged).toContain("Adds on-call ownership.");
  });

  it("drops a model sentence the parser's text already carries, even when it is not a sentence of it", () => {
    // The `includes` half of the repeat rule, on its own (28 Dec 2026). `seen` holds whole parser sentences, so a model
    // fragment that sits inside one of them - the reader's own wording, cut down to a phrase - is not in `seen`, and
    // only the substring test stops it being appended as a sentence of its own. Delete that line alone and this cell is
    // the only one in the file that reds.
    const parsed = "Backend engineer with eight years building payment systems for a payments platform.";
    const fragment = "eight years building payment systems for a payments platform";
    const merged = mergeResumeSummary(parsed, fragment);
    expect(merged, "the model's fragment was appended as its own sentence").toBe(parsed);
    // And a genuinely new sentence still lands, so this cannot pass by dropping everything the model says.
    expect(mergeResumeSummary(parsed, "Comfortable owning on-call.")).toContain("Comfortable owning on-call.");
  });

  it("respects the summary cap", () => {
    const long = "Sentence one is here. ".repeat(200);
    const merged = mergeResumeSummary(long, "Another sentence from the model.");
    expect(merged.length).toBeLessThanOrEqual(AI_FIELD_LENGTH_CAPS.summary);
  });

  it("does not split a sentence at an abbreviation", () => {
    // The same rule the headline card uses: a full stop followed by a lower-case word is not a sentence edge, so this
    // is one sentence and it stays whole.
    const parsed = "Backend engineer at Acme Inc. with four years on payments.";
    expect(splitSummarySentences(parsed)).toEqual([parsed]);
    const merged = mergeResumeSummary(parsed, "Comfortable owning on-call.");
    expect(merged.startsWith(parsed), "the parser's sentence was split or shortened").toBe(true);
  });
});
