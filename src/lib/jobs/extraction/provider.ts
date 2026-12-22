/**
 * Where the model lives, and whether it is safe to claim a batch.
 *
 * Dependency-free on purpose: the worker imports Supabase, which makes the guard hard to test. Here it is a pure
 * function of environment variables plus one HTTP probe, so a cell can prove that a dead endpoint refuses a batch
 * rather than spending it.
 *
 * The rule this encodes, learned the expensive way on 22 Dec: a run that claims rows and only then discovers the
 * model is missing burns an attempt on every row in the batch. Look first, then claim.
 */
export type ProviderKind = "space" | "groq";

export interface ProviderConfig {
  kind: ProviderKind;
  /** OpenAI-compatible base URL, e.g. http://127.0.0.1:8080 inside a Studio, or the Space's origin. */
  baseUrl: string | null;
  authToken: string | null;
  groqModel: string | null;
  groqKeys: string[];
}

export function readProviderConfig(env: Record<string, string | undefined> = process.env): ProviderConfig {
  const kind = (env.EXTRACT_PROVIDER || "space").toLowerCase() === "groq" ? "groq" : "space";
  return {
    kind,
    baseUrl: env.EXTRACT_URL ? env.EXTRACT_URL.replace(/\/$/, "") : null,
    authToken: env.EXTRACT_AUTH_TOKEN ?? null,
    groqModel: env.GROQ_MODEL || "openai/gpt-oss-20b",
    groqKeys: (env.GROQ_API_KEYS || "").split(",").map((k) => k.trim()).filter(Boolean),
  };
}

export class ProviderUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderUnavailable";
  }
}

/**
 * Throws `ProviderUnavailable` when a batch must not be claimed. Never returns a "maybe": either the model answered
 * a health probe, or the run stops.
 */
export async function assertProviderHealthy(
  config: ProviderConfig,
  batchSize: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ remainingQuota: number | null }> {
  if (config.kind === "space") {
    if (!config.baseUrl) throw new ProviderUnavailable("EXTRACT_URL is not set for the space provider");
    let res: Response | null = null;
    try {
      res = await fetchImpl(`${config.baseUrl}/health`, { signal: AbortSignal.timeout(15_000) });
    } catch (err) {
      throw new ProviderUnavailable(`space health probe failed: ${(err as Error).message}`);
    }
    if (!res.ok) throw new ProviderUnavailable(`space health probe returned ${res.status}`);
    return { remainingQuota: null };
  }

  const key = config.groqKeys[0];
  if (!key) throw new ProviderUnavailable("GROQ_API_KEYS is not set for the groq provider");
  const models = await fetchImpl("https://api.groq.com/openai/v1/models", {
    headers: { authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(15_000),
  }).catch((err) => {
    throw new ProviderUnavailable(`groq catalogue probe failed: ${(err as Error).message}`);
  });
  if (!models.ok) throw new ProviderUnavailable(`groq catalogue probe returned ${models.status}`);
  const body = (await models.json()) as { data?: { id: string }[] };
  const ids = (body.data ?? []).map((m) => m.id);
  if (!ids.includes(config.groqModel!)) {
    throw new ProviderUnavailable(`groq does not serve ${config.groqModel}; it serves ${ids.slice(0, 6).join(", ")}`);
  }

  // One token, to read the quota headers. A refused probe costs nothing, so this is cheap insurance.
  const probe = await fetchImpl("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model: config.groqModel, messages: [{ role: "user", content: "ok" }], max_tokens: 1 }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  const remaining = Number(probe?.headers.get("x-ratelimit-remaining-requests") ?? Number.NaN);
  if (Number.isFinite(remaining) && remaining < batchSize) {
    throw new ProviderUnavailable(
      `quota: ${remaining} requests left today for ${config.groqModel}, batch is ${batchSize}. Refusing to claim.`,
    );
  }
  return { remainingQuota: Number.isFinite(remaining) ? remaining : null };
}
