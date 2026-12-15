import { describe, expect, it } from "vitest";
import { GroqKeyPool } from "../../ai/groqKeyPool";
import {
  INGEST_AI_CATEGORIES,
  ambiguityOf,
  buildMessages,
  createAiEnrichmentRunner,
  describeAiEnrichment,
  evidenceInPosting,
  evidenceVerdict,
  parseJsonLoose,
  readAnswer,
  type AiClassifiableJob,
} from "../aiEnrichment";

const KEY_A = "gsk_test_A_aaaaaaaaaaaaaaaa";
const KEY_B = "gsk_test_B_bbbbbbbbbbbbbbbb";

const POSTING = "We are hiring a Senior Backend Engineer to build our payments platform in Node and Postgres.";

const job = (over: Partial<AiClassifiableJob> = {}): AiClassifiableJob => ({
  title: "Senior Backend Engineer",
  description: POSTING,
  category: "other",
  ...over,
});

/** A fetch that answers with one chat-completions body per call, in order. */
const answering = (answers: string[], status = 200) => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const content = answers[Math.min(calls.length - 1, answers.length - 1)];
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
};

const failing = (status: number, headers: Record<string, string> = {}) => {
  const calls: string[] = [];
  const impl = (async (url: string) => {
    calls.push(url);
    return new Response("upstream", { status, headers });
  }) as unknown as typeof fetch;
  return { impl, calls };
};

const pool = (keys = `${KEY_A},${KEY_B}`) => GroqKeyPool.fromEnv({ GROQ_API_KEYS: keys });

describe("ai enrichment: which rows go to the model", () => {
  it("a category the rules settled is never ambiguous, whatever it is", () => {
    expect(ambiguityOf(job({ category: "engineering" }))).toEqual([]);
    expect(ambiguityOf(job({ category: "healthcare" }))).toEqual([]);
    expect(ambiguityOf(job({ category: " Engineering " }))).toEqual([]);
  });

  it("the rules' neutral fallback and an empty category are the only ambiguous states", () => {
    expect(ambiguityOf(job({ category: "other" }))).toEqual(["category-other"]);
    expect(ambiguityOf(job({ category: "" }))).toEqual(["category-missing"]);
    expect(ambiguityOf(job({ category: null }))).toEqual(["category-missing"]);
  });

  it("a settled batch makes no model call at all", async () => {
    const { impl, calls } = answering(['{"category":"engineering","evidence":"Backend Engineer"}']);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl });
    const assignments = await runner.enrich([
      job({ category: "engineering" }),
      job({ category: "design" }),
      job({ category: "product" }),
    ]);
    expect(calls).toHaveLength(0);
    expect(assignments).toEqual([]);
    expect(runner.summary()).toMatchObject({ rowsConsidered: 3, rulesSettled: 3, ambiguous: 0, sent: 0, filled: 0, rulesOnly: 3 });
  });
});

describe("ai enrichment: the answer gate", () => {
  it("takes a listed category whose quote is in the posting", async () => {
    const { impl } = answering(['{"category":"engineering","evidence":"Senior Backend Engineer"}']);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl });
    const assignments = await runner.enrich([job()]);
    expect(assignments).toEqual([
      { index: 0, category: "engineering", evidence: "Senior Backend Engineer", reason: "category-other" },
    ]);
    expect(runner.summary()).toMatchObject({ filled: 1, rejected: 0, rulesOnly: 0 });
  });

  it("rejects a category the rest of the app cannot read", async () => {
    const { impl } = answering(['{"category":"rockstar","evidence":"Senior Backend Engineer"}']);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl });
    expect(await runner.enrich([job()])).toEqual([]);
    expect(runner.summary()).toMatchObject({ filled: 0, rejected: 1, rulesOnly: 1 });
    expect(runner.summary().rejectedBy["not-in-list"]).toBe(1);
  });

  it("rejects an answer whose quote is not in the posting", async () => {
    const { impl } = answering(['{"category":"engineering","evidence":"we pay top of market"}']);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl });
    expect(await runner.enrich([job()])).toEqual([]);
    expect(runner.summary().rejectedBy["no-evidence"]).toBe(1);
  });

  it("rejects an empty category: no answer is better than a guess", async () => {
    const { impl } = answering(['{"category":"","evidence":""}']);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl });
    expect(await runner.enrich([job()])).toEqual([]);
    expect(runner.summary().rejectedBy["empty-answer"]).toBe(1);
  });

  it("counts an empty answer body as no-content, not as a parse failure", async () => {
    // This is the shape a reasoning model returns when its whole token budget went to thinking: finish_reason
    // "length" and content "". It came back "unparsable" for every row of a real probe, which read as a parser bug.
    const { impl } = answering([""]);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl });
    expect(await runner.enrich([job()])).toEqual([]);
    expect(runner.summary().rejectedBy["no-content"]).toBe(1);
    expect(runner.summary().rejectedBy.unparsable).toBe(0);
    expect(readAnswer("", POSTING)).toEqual({ ok: false, reason: "no-content" });
    expect(readAnswer("   \n ", POSTING)).toEqual({ ok: false, reason: "no-content" });
    expect(readAnswer(null, POSTING)).toEqual({ ok: false, reason: "no-content" });
  });

  it("asks for an answer the model can finish: room behind the reasoning and low effort", async () => {
    // The regression this pins: max_tokens 80 with gpt-oss-20b spent 78 tokens reasoning and returned no content,
    // so nothing ever parsed. The answer object needs room of its own.
    const { impl, calls } = answering(['{"category":"engineering","evidence":"Senior Backend Engineer"}']);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl });
    await runner.enrich([job()]);
    const body = JSON.parse(String(calls[0]?.init?.body ?? "{}"));
    expect(body.max_tokens).toBeGreaterThanOrEqual(512);
    expect(body.reasoning_effort).toBe("low");
  });

  it("rejects prose that carries no JSON at all", async () => {
    const { impl } = answering(["I think this is an engineering role."]);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl });
    expect(await runner.enrich([job()])).toEqual([]);
    expect(runner.summary().rejectedBy.unparsable).toBe(1);
  });

  it("deliberate rejections do not stop the pass, transport failures still do", async () => {
    // Five empty answers in a row is the model declining, not a broken provider. It halted a real pass on the
    // 'other' bucket, where the model declines 37% of the time.
    const declining = answering(['{"category":"","evidence":""}']);
    const runnerA = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: declining.impl });
    const rows = Array.from({ length: 8 }, () => job());
    expect(await runnerA.enrich(rows)).toEqual([]);
    expect(runnerA.summary()).toMatchObject({ sent: 8, rejected: 8, failed: 0, stopReason: "done" });

    const broken = failing(500);
    const runnerB = createAiEnrichmentRunner({
      enabled: true,
      pool: pool(),
      fetchImpl: broken.impl,
      maxConsecutiveFailures: 2,
    });
    expect(await runnerB.enrich(rows.slice(0, 4))).toEqual([]);
    expect(runnerB.summary().stopReason).toBe("failing");
    expect(runnerB.summary().sent).toBe(2);
  }, 20_000);


  it("a single word is not evidence, even when it is in the posting", () => {
    // QA's finding: a three-character floor let "the" through as proof of a category.
    expect(evidenceInPosting(POSTING, "the")).toBe(false);
    expect(evidenceInPosting(POSTING, "Engineer")).toBe(false);
    expect(evidenceVerdict(POSTING, "the")).toBe("weak-evidence");
    expect(evidenceVerdict(POSTING, "Senior Backend Engineer")).toBe("ok");
    // A whole paragraph is not a quote either: the ceiling keeps the quote checkable by a human.
    expect(evidenceVerdict(POSTING, `${POSTING} ${POSTING}`)).toBe("weak-evidence");
  });

  it("a one-word answer from the model is rejected as weak evidence, not written", async () => {
    const { impl } = answering(['{"category":"engineering","evidence":"Engineer"}']);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl });
    expect(await runner.enrich([job()])).toEqual([]);
    expect(runner.summary().rejectedBy["weak-evidence"]).toBe(1);
  });

  it("the quote gate and the parser behave as the module claims", () => {
    expect(evidenceInPosting(POSTING, "Senior Backend Engineer")).toBe(true);
    expect(evidenceInPosting(POSTING, "senior   backend engineer")).toBe(true);
    expect(evidenceInPosting(POSTING, "Data Scientist")).toBe(false);
    expect(evidenceInPosting(POSTING, "ab")).toBe(false);
    expect(parseJsonLoose('```json\n{"category":"engineering"}\n```')).toEqual({ category: "engineering" });
    expect(parseJsonLoose("no json here")).toBeNull();
    expect(readAnswer('{"category":"Engineering","evidence":"Senior Backend Engineer"}', POSTING)).toMatchObject({
      ok: true,
      category: "engineering",
    });
  });
});

describe("ai enrichment: how the pass stops", () => {
  it("off is a stated state, not an empty one: every row is counted as rules-only", async () => {
    const { impl, calls } = answering(["{}"]);
    const runner = createAiEnrichmentRunner({ enabled: false, fetchImpl: impl });
    const assignments = await runner.enrich([job(), job({ category: "" }), job({ category: "engineering" })]);
    expect(calls).toHaveLength(0);
    expect(assignments).toEqual([]);
    const s = runner.summary();
    expect(s).toMatchObject({ enabled: false, stopReason: "disabled", rowsConsidered: 3, rulesSettled: 1, ambiguous: 2, rulesOnly: 3 });
    expect(s.notSent.disabled).toBe(2);
    expect(describeAiEnrichment(s)).toContain("is OFF");
  });

  it("enabled with no pool says so instead of quietly counting as off", async () => {
    const runner = createAiEnrichmentRunner({ enabled: true, pool: null });
    expect(await runner.enrich([job()])).toEqual([]);
    const s = runner.summary();
    expect(s).toMatchObject({ enabled: true, stopReason: "no-keys", rulesOnly: 1 });
    expect(s.notSent.noKeys).toBe(1);
  });

  it("the row cap stops the pass and the rest keep their rules answer", async () => {
    const { impl, calls } = answering(['{"category":"engineering","evidence":"Senior Backend Engineer"}']);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl, maxRows: 1 });
    const assignments = await runner.enrich([job(), job(), job()]);
    expect(calls).toHaveLength(1);
    expect(assignments).toHaveLength(1);
    const s = runner.summary();
    expect(s).toMatchObject({ sent: 1, filled: 1, ambiguous: 3, rulesOnly: 2, stopReason: "cap" });
    expect(s.notSent.cap).toBe(2);
  });

  it("the wall-clock budget stops the pass rather than stalling it", async () => {
    let clock = 0;
    const { impl, calls } = answering(['{"category":"engineering","evidence":"Senior Backend Engineer"}']);
    const runner = createAiEnrichmentRunner({
      enabled: true,
      pool: pool(),
      fetchImpl: impl,
      budgetMs: 1_000,
      now: () => clock,
    });
    const first = await runner.enrich([job()]);
    expect(first).toHaveLength(1);
    clock = 5_000;
    const second = await runner.enrich([job()]);
    expect(second).toEqual([]);
    expect(calls).toHaveLength(1);
    const s = runner.summary();
    expect(s).toMatchObject({ stopReason: "budget", filled: 1, rulesOnly: 1 });
    expect(s.notSent.budget).toBe(1);
  });

  it("a rate-limited key is a quota stop, not a failure: the run finishes on rules", async () => {
    const { impl } = failing(429, { "retry-after": "30" });
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(KEY_A), fetchImpl: impl });
    const assignments = await runner.enrich([job(), job()]);
    expect(assignments).toEqual([]);
    const s = runner.summary();
    expect(s).toMatchObject({ stopReason: "quota", filled: 0, failed: 0, rulesOnly: 2 });
    expect(s.notSent.quota).toBe(1); // the row that hit the 429 was sent; only the one after it was not
    expect(s.pool?.keys[0].state).toBe("cooling");
  });

  it("a rejected key is a dead-key stop, and the next row is not sent", async () => {
    const { impl } = failing(401);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(KEY_A), fetchImpl: impl });
    await runner.enrich([job(), job()]);
    const s = runner.summary();
    expect(s).toMatchObject({ stopReason: "dead-keys", rulesOnly: 2 });
    expect(s.notSent.deadKeys).toBe(1); // the row that hit the 401 was sent; only the one after it was not
    expect(s.pool?.keys[0].state).toBe("dead");
  });

  it("repeated call failures stop the pass instead of hammering the provider", async () => {
    const { impl, calls } = failing(400);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl, maxConsecutiveFailures: 2 });
    await runner.enrich([job(), job(), job(), job()]);
    const s = runner.summary();
    expect(calls).toHaveLength(2);
    expect(s).toMatchObject({ stopReason: "failing", failed: 2 });
  });
});

describe("ai enrichment: the summary is honest", () => {
  it("rulesOnly always equals rowsConsidered minus filled, across a mixed batch", async () => {
    const { impl } = answering(['{"category":"engineering","evidence":"Senior Backend Engineer"}']);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl, maxRows: 2 });
    await runner.enrich([
      job({ category: "engineering" }), // settled
      job(), // filled
      job(), // filled
      job(), // over the cap
      job({ category: "" }), // over the cap
    ]);
    const s = runner.summary();
    expect(s.rowsConsidered).toBe(5);
    expect(s.filled).toBe(2);
    expect(s.rulesOnly).toBe(3);
    expect(s.rulesSettled + s.ambiguous).toBe(s.rowsConsidered);
    expect(s.filled + s.rejected + s.failed).toBe(s.sent);
  });

  it("the printed line states the rules-only share, not just the total", async () => {
    const { impl } = answering(['{"category":"engineering","evidence":"Senior Backend Engineer"}']);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl, maxRows: 1 });
    await runner.enrich([job(), job(), job(), job()]);
    const line = describeAiEnrichment(runner.summary());
    expect(line).toContain("1 of 4 rows took a model category");
    expect(line).toContain("3 (75%) kept the rules answer");
    expect(line).toContain("stop cap");
  });

  it("no key material reaches the summary, the printed line or an error", async () => {
    const { impl } = answering(['{"category":"engineering","evidence":"Senior Backend Engineer"}']);
    const runner = createAiEnrichmentRunner({ enabled: true, pool: pool(), fetchImpl: impl });
    await runner.enrich([job(), job()]);
    const printed = JSON.stringify(runner.summary()) + describeAiEnrichment(runner.summary());
    for (const key of [KEY_A, KEY_B]) {
      expect(printed).not.toContain(key);
      expect(printed).not.toContain(key.slice(0, 12));
    }
  });
});

describe("ai enrichment: the prompt", () => {
  it("offers exactly the slugs the app knows, and caps what it sends", () => {
    const messages = buildMessages({ title: "Backend Engineer", description: "x".repeat(10_000) });
    const system = messages[0].content;
    for (const slug of INGEST_AI_CATEGORIES) expect(system).toContain(slug);
    expect(system).not.toContain("other,");
    expect(system).toContain("An empty answer is always better than a guess");
    expect(messages[1].content.length).toBeLessThan(2_500);
  });
});
