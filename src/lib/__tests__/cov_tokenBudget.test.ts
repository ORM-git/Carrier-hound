import { describe, expect, it } from "vitest";
import {
  countTokens,
  FIELD_TRIM_PRIORITIES,
  getTokenizer,
  OPERATION_TOKEN_CAPS,
  trimPromptFields,
  trimTextToTokens,
} from "../ai/tokenBudget";

describe("cov: ai/tokenBudget counting and trimming", () => {
  it("countTokens is 0 for null, undefined, empty and non-string", () => {
    expect(countTokens(null)).toBe(0);
    expect(countTokens(undefined)).toBe(0);
    expect(countTokens("")).toBe(0);
    expect(countTokens(5 as unknown as string)).toBe(0);
  });

  it("countTokens uses cl100k_base and treats special markers as text", () => {
    expect(countTokens("hello world")).toBe(2);
    expect(() => countTokens("<|endoftext|>")).not.toThrow();
    expect(countTokens("<|endoftext|>")).toBeGreaterThan(1);
  });

  it("getTokenizer returns a cached singleton", () => {
    expect(getTokenizer()).toBe(getTokenizer());
  });

  it("trimTextToTokens returns '' for empty input or a non-positive budget", () => {
    expect(trimTextToTokens(null, 10)).toBe("");
    expect(trimTextToTokens("abc", 0)).toBe("");
    expect(trimTextToTokens("abc", -3)).toBe("");
  });

  it("trimTextToTokens returns the original text when it already fits", () => {
    const text = "The quick brown fox";
    expect(trimTextToTokens(text, countTokens(text))).toBe(text);
  });

  it("trimTextToTokens cuts to at most maxTokens as a prefix of the input", () => {
    const text = "one two three four five six seven eight nine ten";
    const out = trimTextToTokens(text, 3);
    expect(countTokens(out)).toBeLessThanOrEqual(3);
    expect(text.startsWith(out)).toBe(true);
    expect(out.length).toBeGreaterThan(0);
  });

  it("trimTextToTokens never ends on a broken multi-byte character", () => {
    const text = "日本語のテキストを含む長い文章です。".repeat(5);
    for (let n = 1; n < 12; n++) {
      expect(trimTextToTokens(text, n)).not.toContain("�");
    }
  });
});

describe("cov: ai/tokenBudget trimPromptFields", () => {
  const long = "word ".repeat(200).trim();

  it("returns fields untouched when within budget", () => {
    const res = trimPromptFields({
      fields: [{ name: "a", content: "hello world", priority: 1 }],
      maxTotalTokens: 10,
      fixedTokens: 3,
    });
    expect(res).toEqual({ fields: { a: "hello world" }, trimmedFields: [], totalTokens: 5, initialTokens: 5, isTrimmed: false });
  });

  it("trims the lowest-priority field first and stops once under budget", () => {
    const res = trimPromptFields({
      fields: [
        { name: "high", content: long, priority: 5 },
        { name: "low", content: long, priority: 1 },
      ],
      maxTotalTokens: 300,
    });
    expect(res.trimmedFields).toEqual(["low"]);
    expect(res.fields.high).toBe(long);
    expect(res.totalTokens).toBeLessThanOrEqual(300);
    expect(res.initialTokens).toBe(400);
    expect(res.isTrimmed).toBe(true);
  });

  it("never trims protected fields or priority >= 100", () => {
    const res = trimPromptFields({
      fields: [
        { name: "sys", content: long, priority: 1, protected: true },
        { name: "title", content: long, priority: 100 },
        { name: "jd", content: long, priority: 2 },
      ],
      maxTotalTokens: 450,
    });
    expect(res.fields.sys).toBe(long);
    expect(res.fields.title).toBe(long);
    expect(res.trimmedFields).toEqual(["jd"]);
  });

  it("respects minTokens and moves on to the next field", () => {
    const res = trimPromptFields({
      fields: [
        { name: "a", content: long, priority: 1, minTokens: 150 },
        { name: "b", content: long, priority: 2 },
      ],
      maxTotalTokens: 250,
    });
    expect(countTokens(res.fields.a)).toBe(150);
    expect(res.trimmedFields).toEqual(["a", "b"]);
    expect(res.totalTokens).toBeLessThanOrEqual(250);
  });

  it("PINNED: returns over budget without error when nothing can be trimmed", () => {
    const res = trimPromptFields({
      fields: [{ name: "sys", content: long, priority: 1, protected: true }],
      maxTotalTokens: 10,
      fixedTokens: 5,
    });
    expect(res.isTrimmed).toBe(false);
    expect(res.totalTokens).toBe(205);
    expect(res.totalTokens).toBeGreaterThan(10);
  });

  it("documented caps and priorities stay consistent", () => {
    expect(Object.keys(FIELD_TRIM_PRIORITIES).sort()).toEqual(Object.keys(OPERATION_TOKEN_CAPS).sort());
    for (const list of Object.values(FIELD_TRIM_PRIORITIES)) {
      expect(list.some((f) => f.priority < 100)).toBe(true);
    }
  });
});
