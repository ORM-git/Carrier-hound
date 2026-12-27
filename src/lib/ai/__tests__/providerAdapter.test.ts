import { afterEach, describe, it, expect, beforeEach, vi } from "vitest";
import {
  executeAiCore,
  handleAiRequest,
  _resetAiRateLimitStore,
  GroqCircuitBreaker,
  AiServiceDeps,
} from "../serviceHandler";
import {
  AiTextCompletionProviderAdapter,
  AiTextCompletionRequest,
  AiTextCompletionResponse,
  AiTextCompletionOptions,
  AiProviderUpstreamError,
  GROQ_CHAT_COMPLETIONS_URL,
  buildGroqChatCompletionBody,
  createGroqTextCompletionAdapter,
} from "../providerAdapter";

class FakeTextCompletionAdapter implements AiTextCompletionProviderAdapter {
  readonly provider = "fake-test-provider";
  readonly calls: Array<{
    request: AiTextCompletionRequest;
    options?: AiTextCompletionOptions;
  }> = [];

  private handler: (
    request: AiTextCompletionRequest,
    options?: AiTextCompletionOptions
  ) => Promise<AiTextCompletionResponse | string>;

  constructor(
    handler: (
      request: AiTextCompletionRequest,
      options?: AiTextCompletionOptions
    ) => Promise<AiTextCompletionResponse | string>
  ) {
    this.handler = handler;
  }

  async completeText(
    request: AiTextCompletionRequest,
    options?: AiTextCompletionOptions
  ): Promise<AiTextCompletionResponse | string> {
    this.calls.push({ request, options });
    return this.handler(request, options);
  }
}

function createHarness(overrides: Partial<AiServiceDeps> = {}) {
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  let refundedQuotas = 0;
  let refundedSets = 0;

  const makeTableBuilder = (table: string): any => {
    const builder: any = {
      select: () => builder,
      eq: () => builder,
      maybeSingle: async () => {
        if (table === "ai_usage_quotas") {
          return { data: { count: 1, total_tokens: 250 }, error: null };
        }
        return { data: null, error: null };
      },
      single: async () => ({ data: null, error: null }),
      insert: async () => ({ error: null }),
      update: (values: Record<string, unknown>) => {
        if (table === "ai_usage_quotas" && values && values.count === 0) {
          refundedQuotas++;
        }
        return builder;
      },
      order: () => builder,
      limit: () => builder,
    };
    return builder;
  };

  const supabaseAdmin = {
    auth: {
      getUser: async () => ({
        data: {
          user: {
            id: "user-adapter-test-1",
            email: "pro@careermonke.example",
            app_metadata: { approved: true },
          },
        },
        error: null,
      }),
    },
    from: (table: string) => makeTableBuilder(table),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      if (fn === "check_and_increment_ai_quota") {
        return {
          data: { allowed: true, current_count: 1, limit: 30 },
          error: null,
        };
      }
      if (fn === "ai_global_budget_reserve") {
        return {
          data: [{ allowed: true, current_tokens: 500, remaining: 1500000 }],
          error: null,
        };
      }
      if (fn === "ai_global_budget_settle") {
        return { data: { settled: true }, error: null };
      }
      if (fn === "ai_concurrency_acquire") {
        return { data: true, error: null };
      }
      if (fn === "ai_concurrency_release") {
        return { data: { released: true }, error: null };
      }
      return { data: null, error: null };
    },
  };

  const breaker = new GroqCircuitBreaker({
    failureThreshold: 2,
    cooldownMs: 5000,
  });

  const deps: AiServiceDeps = {
    supabaseAdmin,
    getSupabaseAdmin: () => supabaseAdmin,
    getServerEntitlement: async () =>
      ({
        tier: "pro",
        isPro: true,
        status: "active",
      }) as any,
    isUserApproved: async () => true,
    checkSharedRateLimit: async () => ({
      allowed: true,
      retryAfter: 0,
      currentCount: 1,
      source: "shared" as const,
    }),
    consumeSet: async () => ({
      success: true,
      alreadyConsumed: false,
      remaining: 9,
    }),
    refundSet: async () => {
      refundedSets++;
      return { success: true, refunded: true };
    },
    circuitBreaker: breaker,
    env: {
      NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-role-test-key",
      GROQ_API_KEY: "gsk_test_adapter_key",
    },
    ...overrides,
  };

  return {
    deps,
    breaker,
    rpcCalls,
    getRefundedQuotas: () => refundedQuotas,
    getRefundedSets: () => refundedSets,
    getSettledTokens: () =>
      rpcCalls
        .filter((call) => call.fn === "ai_global_budget_settle")
        .map((call) => call.args.p_actual as number),
  };
}

const VALID_JOB_FIT_PARAMS = {
  candidate: {
    name: "Jane Doe",
    headline: "Senior Backend Engineer",
    skills: ["TypeScript", "PostgreSQL", "Node.js"],
  },
  job: {
    title: "Staff Backend Engineer",
    company: "Acme Cloud",
    description: "Build resilient backend services in TypeScript and PostgreSQL.",
  },
};

describe("Provider Abstraction Layer (AiTextCompletionProviderAdapter)", () => {
  beforeEach(() => {
    _resetAiRateLimitStore();
  });

  it("swaps in an offline FakeTextCompletionAdapter for successful JSON completion and preserves call/response contracts", async () => {
    const fakeAdapter = new FakeTextCompletionAdapter(async () => ({
      choices: [
        {
          message: {
            content: JSON.stringify({
              score: 88,
              matchedSkills: ["TypeScript", "PostgreSQL"],
              missingSkills: ["Kubernetes"],
              summary: "Strong backend systems alignment with TypeScript and PostgreSQL.",
            }),
          },
        },
      ],
      usage: {
        prompt_tokens: 310,
        completion_tokens: 95,
        total_tokens: 405,
      },
    }));

    const harness = createHarness({ providerAdapter: fakeAdapter });

    const response = await executeAiCore(
      "127.0.0.1",
      "Bearer valid-jwt",
      {
        operation: "job_fit",
        params: VALID_JOB_FIT_PARAMS,
      },
      harness.deps
    );

    expect(response.statusCode).toBe(200);
    expect(fakeAdapter.calls).toHaveLength(1);

    const { request, options } = fakeAdapter.calls[0];
    expect(request.model).toBe("openai/gpt-oss-20b");
    expect(request.maxOutputTokens).toBe(1000);
    expect(request.temperature).toBe(0.1);
    expect(request.jsonMode).toBe(true);
    expect(typeof request.estimatedInputTokens).toBe("number");
    expect(request.messages).toHaveLength(2);
    expect(request.messages[0].role).toBe("system");
    expect(request.messages[1].role).toBe("user");
    expect(options?.apiKey).toBe("gsk_test_adapter_key");
    expect(options?.signal).toBeInstanceOf(AbortSignal);

    expect(response.body.success).toBe(true);
    expect(response.body.operation).toBe("job_fit");
    expect(response.body.model).toBe("openai/gpt-oss-20b");
    expect(response.body.result).toEqual({
      score: 88,
      matchedSkills: ["TypeScript", "PostgreSQL"],
      missingSkills: ["Kubernetes"],
      summary: "Strong backend systems alignment with TypeScript and PostgreSQL.",
    });
    expect(harness.getSettledTokens()).toEqual([405]);
    expect(harness.getRefundedQuotas()).toBe(0);
    expect(harness.breaker.getState()).toBe("CLOSED");
  });

  /* Money, 20 Dec. Nothing in this file reached the metered path: every cell ran job_fit or a non-metered operation
     with a consumeSet stub that always succeeds, so the quota refusal, the refund of a consumed set and the
     idempotent replay were all real code no test could fail. These four cells drive resume_tailor, the only kind of
     request that spends a reader's set. */
  const METERED_CANDIDATE = {
    name: "Jane Doe",
    email: "jane@example.com",
    phone: "+10000000000",
    headline: "Senior Backend Engineer",
    summary: "Backend engineer working in TypeScript and PostgreSQL.",
    skills: ["TypeScript", "PostgreSQL"],
    experience: [
      {
        id: "exp1",
        company: "Acme Cloud",
        role: "Senior Backend Engineer",
        startDate: "2021-01",
        endDate: "Present",
        bullets: ["Built the billing service in TypeScript."],
      },
    ],
    education: [{ id: "edu1", degree: "BSc Computer Science", institution: "State University", year: "2018" }],
    certifications: [],
    updatedAt: "2026-12-20T00:00:00.000Z",
  };

  const METERED_JOB = {
    title: "Staff Backend Engineer",
    company: "Acme Cloud",
    description: "Build resilient backend services in TypeScript and PostgreSQL.",
  };

  const meteredAdapter = (calls: { count: number }) => {
    calls.count = 0;
    return new FakeTextCompletionAdapter(async () => {
      calls.count += 1;
      return {
        choices: [
          {
            message: {
              content: JSON.stringify({
                tailoredSummary: "Backend engineer working in TypeScript and PostgreSQL.",
                highlightedSkills: ["TypeScript", "PostgreSQL"],
                tailoredBullets: { exp1: ["Built the billing service in TypeScript."] },
              }),
            },
          },
        ],
        usage: { prompt_tokens: 200, completion_tokens: 60, total_tokens: 260 },
      };
    });
  };

  it("refuses a metered generation when the reader has no set left, and never calls the provider", async () => {
    const calls = { count: 0 };
    const harness = createHarness({
      providerAdapter: meteredAdapter(calls),
      consumeSet: async () => ({ success: false, alreadyConsumed: false, code: "QUOTA_EXHAUSTED", error: "No sets left" }),
    });

    const response = await executeAiCore(
      "127.0.0.1",
      "Bearer valid-jwt",
      { operation: "resume_tailor", params: { candidate: METERED_CANDIDATE, job: METERED_JOB } },
      harness.deps
    );

    expect(response.statusCode).toBe(403);
    expect(response.body.code).toBe("QUOTA_EXHAUSTED");
    expect(calls.count).toBe(0);
  });

  it("answers 429 rather than 403 when the refusal is the daily fair-use cap", async () => {
    const calls = { count: 0 };
    const harness = createHarness({
      providerAdapter: meteredAdapter(calls),
      consumeSet: async () => ({ success: false, alreadyConsumed: false, code: "DAILY_LIMIT_REACHED", error: "Daily cap" }),
    });

    const response = await executeAiCore(
      "127.0.0.1",
      "Bearer valid-jwt",
      { operation: "resume_tailor", params: { candidate: METERED_CANDIDATE, job: METERED_JOB } },
      harness.deps
    );

    expect(response.statusCode).toBe(429);
    expect(calls.count).toBe(0);
  });

  it("replays a repeated idempotency key without calling the provider again", async () => {
    const calls = { count: 0 };
    const harness = createHarness({
      providerAdapter: meteredAdapter(calls),
      consumeSet: async () => ({
        success: true,
        alreadyConsumed: true,
        cachedResult: {
          tailoredSummary: "Backend engineer working in TypeScript and PostgreSQL.",
          highlightedSkills: ["TypeScript"],
          tailoredBullets: { exp1: ["Built the billing service in TypeScript."] },
        },
      }),
    });

    const response = await executeAiCore(
      "127.0.0.1",
      "Bearer valid-jwt",
      { operation: "resume_tailor", params: { candidate: METERED_CANDIDATE, job: METERED_JOB } },
      harness.deps
    );

    expect(calls.count).toBe(0);
    expect(response.statusCode).toBe(200);
  });

  it("refunds the consumed set when the generation fails after the set was taken", async () => {
    const calls = { count: 0 };
    const adapter = meteredAdapter(calls);
    const harness = createHarness({
      // The override is `completeText`, the one method executeAiCore calls. It used to be `complete`, and the object
      // was built by spreading the fake: a spread copies own fields, and a class method lives on the prototype, so the
      // spread dropped `completeText` entirely. The call then threw `TypeError: adapter.completeText is not a
      // function`, which the generic catch answered with 502 and a refund - so the cell was green while never reaching
      // the error kind it was written to test. Built as a literal with both members so the shape cannot go missing.
      providerAdapter: {
        provider: adapter.provider,
        completeText: async () => {
          throw new AiProviderUpstreamError("http_status", "upstream down", { status: 500 });
        },
      },
    });

    const response = await executeAiCore(
      "127.0.0.1",
      "Bearer valid-jwt",
      { operation: "resume_tailor", params: { candidate: METERED_CANDIDATE, job: METERED_JOB } },
      harness.deps
    );

    expect(response.statusCode).toBe(502);
    // The message is the http_status branch's, not the generic network one. This is the assertion that makes the cell
    // discriminate: a plain Error thrown here lands on the generic branch and answers the network message instead, so
    // the cell reds if the adapter's error kind stops reaching the catch.
    expect(response.body).toEqual({ error: "AI service generation failed. Please try again." });
    expect(harness.getRefundedSets()).toBe(1);
  });

  /* Row 467. Every refund above is an inner one: the failure is caught where it happens and answers 502. These cells
     drive the outer catch of executeAiCore, the one place that gives the reader's set or quota back when something
     throws past all of that. The throw is the breaker's own bookkeeping, after the provider has answered and after the
     request was paid for, where nothing inner catches it. */
  describe("a request that throws past the inner handling", () => {
    const THROWN = "breaker bookkeeping failed";
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const run = async (operation: "resume_tailor" | "job_fit", overrides: Partial<AiServiceDeps> = {}) => {
      const breaker = new GroqCircuitBreaker({ failureThreshold: 2, cooldownMs: 5000 });
      vi.spyOn(breaker, "recordSuccess").mockImplementation(() => {
        throw new Error(THROWN);
      });
      const calls = { count: 0 };
      const consumedSets: unknown[][] = [];
      const harness = createHarness({
        providerAdapter: meteredAdapter(calls),
        circuitBreaker: breaker,
        consumeSet: async (...args) => {
          consumedSets.push(args);
          return { success: true, alreadyConsumed: false, remaining: 9 };
        },
        ...overrides,
      });
      const params = operation === "job_fit" ? VALID_JOB_FIT_PARAMS : { candidate: METERED_CANDIDATE, job: METERED_JOB };
      const response = await handleAiRequest(
        new Request("https://example.invalid/api/ai", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer valid-jwt" },
          body: JSON.stringify({ operation, params }),
        }),
        harness.deps
      );
      // The provider answered, so nothing before the throw refused the request or refunded it.
      expect(calls.count).toBe(1);
      expect(breaker.recordSuccess).toHaveBeenCalledTimes(1);
      return { harness, consumedSets, status: response.status, body: await response.json() };
    };

    it("answers 500 and refunds the set it consumed", async () => {
      const refundedSets: unknown[][] = [];
      const { harness, consumedSets, status, body } = await run("resume_tailor", {
        refundSet: async (...args) => {
          refundedSets.push(args);
          return { success: true, refunded: true };
        },
      });

      expect(status).toBe(500);
      expect(body).toEqual({ error: THROWN });
      expect(consumedSets).toHaveLength(1);
      const [userId, kind, key] = consumedSets[0];
      expect(refundedSets, "the reader paid a set for a failed request and did not get it back").not.toHaveLength(0);
      expect(refundedSets[0], "the refund names another reader, key or kind than the charge").toEqual([userId, key, expect.any(Date), kind]);
      expect(harness.getRefundedQuotas(), "a set request gave back a daily quota").toBe(0);
    });

    it("refunds the daily quota, and no set, when the operation is metered by quota", async () => {
      const { harness, consumedSets, status, body } = await run("job_fit");

      expect(status).toBe(500);
      expect(body).toEqual({ error: THROWN });
      expect(consumedSets).toHaveLength(0);
      expect(harness.getRefundedQuotas(), "the reader's daily quota was not given back").not.toBe(0);
      expect(harness.getRefundedSets(), "a quota request gave back a set").toBe(0);
    });

    it("logs a refund that throws, and answers the caller the same as before", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { status, body } = await run("resume_tailor", {
        refundSet: async () => {
          throw new Error("refund store is down");
        },
      });

      expect(status).toBe(500);
      expect(body, "the refund's own error reached the caller").toEqual({ error: THROWN });
      const logged = warn.mock.calls.flat().map(String).filter((line) => line.includes("Error refunding consumed set on unhandled error"));
      expect(logged, "a refund that failed left no trace in the log").toHaveLength(1);
      expect(logged[0]).toContain("refund store is down");
    });

    it("refunds once, not twice, for a set and for a quota", async () => {
      const set = await run("resume_tailor");
      expect(set.harness.getRefundedSets(), "refunds for one consumed set").toBe(1);
      const quota = await run("job_fit");
      expect(quota.harness.getRefundedQuotas(), "refunds for one consumed quota").toBe(1);
    });
  });

  it("enforces timeout on a hanging providerAdapter, trips failure accounting, settles 0 tokens, and refunds quota", async () => {
    let signalAborted = false;
    const hangingAdapter = new FakeTextCompletionAdapter(
      (_req, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => {
              signalAborted = true;
              const err = new Error("Aborted by signal");
              err.name = "AbortError";
              reject(err);
            },
            { once: true }
          );
        })
    );

    const harness = createHarness({
      providerAdapter: hangingAdapter,
      groqTimeoutMs: 40,
    });

    const response = await executeAiCore(
      "127.0.0.1",
      "Bearer valid-jwt",
      {
        operation: "job_fit",
        params: VALID_JOB_FIT_PARAMS,
      },
      harness.deps
    );

    expect(signalAborted).toBe(true);
    expect(response.statusCode).toBe(502);
    expect(response.body).toEqual({
      error: "AI service request failed or timed out. Please try again.",
    });
    expect(harness.getSettledTokens()).toEqual([0]);
    expect(harness.getRefundedQuotas()).toBe(1);
    expect(
      harness.rpcCalls.some((call) => call.fn === "ai_concurrency_release")
    ).toBe(true);
  });

  it("preserves exact 502 error mappings, budget settlement (0), and quota rollback across network, HTTP status, invalid JSON, and empty output failures", async () => {
    const cases: Array<{
      label: string;
      impl: () => Promise<AiTextCompletionResponse>;
      expectedError: string;
    }> = [
      {
        label: "network failure",
        impl: async () => {
          throw new AiProviderUpstreamError(
            "network",
            "AI service request failed or timed out. Please try again.",
            { cause: new Error("ECONNRESET") }
          );
        },
        expectedError: "AI service request failed or timed out. Please try again.",
      },
      {
        label: "upstream HTTP 503 status",
        impl: async () => {
          throw new AiProviderUpstreamError(
            "http_status",
            "AI service generation failed. Please try again.",
            { status: 503 }
          );
        },
        expectedError: "AI service generation failed. Please try again.",
      },
      {
        label: "invalid upstream JSON",
        impl: async () => {
          throw new AiProviderUpstreamError(
            "invalid_json",
            "AI service returned an invalid response. Please try again.",
            { cause: new SyntaxError("Unexpected token <") }
          );
        },
        expectedError: "AI service returned an invalid response. Please try again.",
      },
      {
        label: "empty completion content",
        impl: async () => ({
          choices: [{ message: { content: "" } }],
        }),
        expectedError: "AI service returned an empty generation.",
      },
    ];

    for (const testCase of cases) {
      _resetAiRateLimitStore();
      const adapter = new FakeTextCompletionAdapter(testCase.impl);
      const harness = createHarness({ providerAdapter: adapter });

      const res = await executeAiCore(
        "127.0.0.1",
        "Bearer valid-jwt",
        {
          operation: "job_fit",
          params: VALID_JOB_FIT_PARAMS,
        },
        harness.deps
      );

      expect(res.statusCode, testCase.label).toBe(502);
      expect(res.body, testCase.label).toEqual({ error: testCase.expectedError });
      expect(harness.getSettledTokens(), testCase.label).toEqual([0]);
      expect(harness.getRefundedQuotas(), testCase.label).toBe(1);
    }
  });

  it("opens the circuit breaker after threshold providerAdapter failures and short-circuits with 503 before calling the adapter", async () => {
    const failingAdapter = new FakeTextCompletionAdapter(async () => {
      throw new AiProviderUpstreamError(
        "http_status",
        "AI service generation failed. Please try again.",
        { status: 502 }
      );
    });

    const harness = createHarness({ providerAdapter: failingAdapter });
    const reqBody = {
      operation: "job_fit",
      params: VALID_JOB_FIT_PARAMS,
    };

    const first = await executeAiCore("127.0.0.1", "Bearer valid-jwt", reqBody, harness.deps);
    const second = await executeAiCore("127.0.0.1", "Bearer valid-jwt", reqBody, harness.deps);
    expect(first.statusCode).toBe(502);
    expect(second.statusCode).toBe(502);
    expect(harness.breaker.getState()).toBe("OPEN");
    expect(failingAdapter.calls).toHaveLength(2);

    const third = await executeAiCore("127.0.0.1", "Bearer valid-jwt", reqBody, harness.deps);
    expect(third.statusCode).toBe(503);
    expect(third.body.error).toBe("AI temporarily busy");
    // Adapter must NOT be invoked while circuit is open
    expect(failingAdapter.calls).toHaveLength(2);
  });

  it("negative control: rejects malformed JSON output from a swapped adapter with 502 and rolls back quota", async () => {
    const badJsonAdapter = new FakeTextCompletionAdapter(async () => ({
      choices: [
        {
          message: {
            content: "not-valid-json-at-all",
          },
        },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    }));

    const harness = createHarness({ providerAdapter: badJsonAdapter });

    const res = await executeAiCore(
      "127.0.0.1",
      "Bearer valid-jwt",
      {
        operation: "job_fit",
        params: VALID_JOB_FIT_PARAMS,
      },
      harness.deps
    );

    expect(res.statusCode).toBe(502);
    expect(res.body.error).toContain("invalid JSON returned for 'job_fit'");
    expect(harness.getSettledTokens()).toEqual([0]);
    expect(harness.getRefundedQuotas()).toBe(1);
  });

  it("preserves the Groq HTTP request contract in createGroqTextCompletionAdapter (URL, headers, body, response_format, and error mapping)", async () => {
    const capturedCalls: Array<{ url: string; init?: RequestInit }> = [];

    const mockFetch: typeof fetch = async (input: any, init?: RequestInit) => {
      capturedCalls.push({ url: String(input), init });
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "{\"score\":91}" } }],
          usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const groqAdapter = createGroqTextCompletionAdapter({ fetchImpl: mockFetch });
    expect(groqAdapter.provider).toBe("groq");

    const jsonReq: AiTextCompletionRequest = {
      operation: "job_fit",
      model: "llama-3.1-8b-instant",
      messages: [
        { role: "system", content: "System instruction" },
        { role: "user", content: "User payload" },
      ],
      maxOutputTokens: 800,
      temperature: 0.2,
      jsonMode: true,
    };

    const controller = new AbortController();
    const result = await groqAdapter.completeText(jsonReq, {
      apiKey: "gsk_unit_test_secret",
      signal: controller.signal,
    });

    expect(capturedCalls).toHaveLength(1);
    expect(capturedCalls[0].url).toBe(GROQ_CHAT_COMPLETIONS_URL);
    expect(capturedCalls[0].init?.method).toBe("POST");
    expect(capturedCalls[0].init?.headers).toEqual({
      "Content-Type": "application/json",
      Authorization: "Bearer gsk_unit_test_secret",
    });
    expect(capturedCalls[0].init?.signal).toBe(controller.signal);

    const sentBody = JSON.parse(String(capturedCalls[0].init?.body));
    expect(sentBody).toEqual({
      model: "llama-3.1-8b-instant",
      messages: jsonReq.messages,
      max_tokens: 800,
      temperature: 0.2,
      response_format: { type: "json_object" },
    });
    expect(result).toEqual({
      choices: [{ message: { content: "{\"score\":91}" } }],
      usage: { prompt_tokens: 50, completion_tokens: 10, total_tokens: 60 },
    });

    // Plain-text operation (jsonMode: false) omits response_format
    const plainBody = buildGroqChatCompletionBody({
      ...jsonReq,
      operation: "cover_letter",
      jsonMode: false,
    });
    expect(plainBody).not.toHaveProperty("response_format");
  });
});
