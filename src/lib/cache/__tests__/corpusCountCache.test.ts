import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// hoisted: vi.mock is hoisted above the imports, so a plain const would be in its temporal dead zone
const mocks = vi.hoisted(() => {
  const store = new Map<string, string>();
  const adapter = {
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    set: vi.fn(async (k: string, v: string, _o?: { exSeconds?: number }) => {
      store.set(k, v);
      return true;
    }),
  };
  return { store, adapter };
});
const { store, adapter } = mocks;

vi.mock("@/lib/cache/redis", () => ({ getRedis: () => mocks.adapter }));

import {
  CORPUS_COUNT_FRESH_SECONDS,
  CORPUS_COUNT_LAST_GOOD_SECONDS,
  readCorpusCount,
  readCorpusCountLastGood,
  writeCorpusCount,
} from "../corpusCountCache";

beforeEach(() => {
  store.clear();
  adapter.get.mockClear();
  adapter.set.mockClear();
  delete process.env.CORPUS_COUNT_CACHE_DISABLED;
});

afterEach(() => {
  delete process.env.CORPUS_COUNT_CACHE_DISABLED;
});

describe("corpus count cache", () => {
  it("stores a fresh entry and a last-good entry behind it", async () => {
    await writeCorpusCount(756031);
    expect(adapter.set).toHaveBeenCalledTimes(2);
    const ttls = adapter.set.mock.calls.map((c) => c[2]?.exSeconds);
    expect(ttls).toEqual([CORPUS_COUNT_FRESH_SECONDS, CORPUS_COUNT_LAST_GOOD_SECONDS]);
    expect(await readCorpusCount()).toBe(756031);
    expect(await readCorpusCountLastGood()).toBe(756031);
  });

  it("is a miss before anything is written", async () => {
    expect(await readCorpusCount()).toBeNull();
    expect(await readCorpusCountLastGood()).toBeNull();
  });

  it("ignores a malformed entry instead of returning NaN", async () => {
    store.set("cc:v1:corpus:active-jobs", "not-a-number");
    expect(await readCorpusCount()).toBeNull();
    store.set("cc:v1:corpus:active-jobs", "-5");
    expect(await readCorpusCount()).toBeNull();
  });

  it("does nothing at all under the kill switch", async () => {
    process.env.CORPUS_COUNT_CACHE_DISABLED = "true";
    await writeCorpusCount(756031);
    expect(adapter.set).not.toHaveBeenCalled();
    expect(await readCorpusCount()).toBeNull();
  });

  it("refuses to store a value that is not a count", async () => {
    await writeCorpusCount(-1);
    await writeCorpusCount(1.5);
    expect(adapter.set).not.toHaveBeenCalled();
  });
});
