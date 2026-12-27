// Owner, 17 Dec: a cached degraded pool was reported as a fresh pool timeout on every serve. The entry lives for 60
// seconds, so one real overrun became one Sentry event per serve, each carrying the cost of a cache read rather than
// the overrun behind it. The page now says which serve it was and stays quiet for a cached one.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/monitoring/GlobalErrorReporter", () => ({ reportClientError: vi.fn() }));

import { reportNonDeadlineDegradedAnswer } from "@/app/jobs/degradedServeReport";
import { reportClientError } from "@/components/monitoring/GlobalErrorReporter";

const rows = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
const message = () => String(vi.mocked(reportClientError).mock.calls[0]?.[0] ?? "");

beforeEach(() => { vi.mocked(reportClientError).mockClear(); });

describe("a degraded answer that carries rows", () => {
  it("does not report when the answer came from the cached degraded pool", () => {
    reportNonDeadlineDegradedAnswer({
      isDegraded: true,
      jobs: rows,
      degradedReason: "pool-timeout",
      serverTiming: 'poolcache;dur=9;desc="hit", pooldegradedcache;dur=1, pool;dur=9, strict;dur=9, total;dur=152',
    });
    expect(vi.mocked(reportClientError)).not.toHaveBeenCalled();
  });

  it("reports a fresh degraded pool, and says it was fresh", () => {
    reportNonDeadlineDegradedAnswer({
      isDegraded: true,
      jobs: rows,
      degradedReason: "pool-timeout",
      serverTiming: 'poolcache;dur=8001;desc="miss", pool;dur=8001, strict;dur=8020, total;dur=8100',
    });
    expect(vi.mocked(reportClientError)).toHaveBeenCalledTimes(1);
    expect(message()).toContain("poolcache=miss");
    expect(message()).toContain("src=fresh");
    expect(message()).toContain("pool=8001ms");
    expect(message()).toContain("total=8100ms");
  });

  it("says unknown, not fresh, when the header predates the cache marks", () => {
    reportNonDeadlineDegradedAnswer({
      isDegraded: true,
      jobs: rows,
      degradedReason: "pool-timeout",
      serverTiming: "pool;dur=8001, strict;dur=8020, total;dur=8100",
    });
    expect(vi.mocked(reportClientError)).toHaveBeenCalledTimes(1);
    expect(message()).toContain("poolcache=?");
    expect(message()).toContain("src=?");
    expect(message()).not.toContain("src=fresh");
  });

  it("stays quiet for a guest, whose answer carries no marks but does carry the source", () => {
    // Owner, 17 Dec: a reader whose session did not resolve gets one coarse total, so the phase marks are not there to
    // read. The answer states its source in its own header for exactly that reader.
    reportNonDeadlineDegradedAnswer({
      isDegraded: true,
      jobs: rows,
      degradedReason: "pool-timeout",
      serverTiming: "total;dur=6",
      degradedSource: "cache",
    });
    expect(vi.mocked(reportClientError)).not.toHaveBeenCalled();
  });

  it("still reports a guest's fresh degradation, and says it was fresh", () => {
    reportNonDeadlineDegradedAnswer({
      isDegraded: true,
      jobs: rows,
      degradedReason: "pool-timeout",
      serverTiming: "total;dur=2527",
      degradedSource: "fresh",
    });
    expect(vi.mocked(reportClientError)).toHaveBeenCalledTimes(1);
    expect(message()).toContain("src=fresh");
    expect(message()).toContain("total=2527ms");
  });

  it("takes the answer's own statement over the marks when the two disagree", () => {
    // A cached entry served to a resolved reader carries both, and they agree. If a future header ever disagreed with
    // the marks, the server's statement is the one that is not an inference.
    reportNonDeadlineDegradedAnswer({
      isDegraded: true,
      jobs: rows,
      degradedReason: "pool-timeout",
      serverTiming: 'poolcache;dur=1;desc="hit", pooldegradedcache;dur=1, pool;dur=9, strict;dur=9, total;dur=152',
      degradedSource: "fresh",
    });
    expect(vi.mocked(reportClientError)).toHaveBeenCalledTimes(1);
    expect(message()).toContain("src=fresh");
  });

  it("reports when the source is not one of the two values, rather than assuming silence", () => {
    // Silence is only owed to an answer that says it came from the cache. An unrecognised value is not that answer.
    reportNonDeadlineDegradedAnswer({
      isDegraded: true,
      jobs: rows,
      degradedReason: "pool-timeout",
      serverTiming: "total;dur=6",
      degradedSource: "CACHE" as any,
    });
    expect(vi.mocked(reportClientError)).toHaveBeenCalledTimes(1);
    expect(message()).toContain("src=?");
  });

  it("keeps the existing silences: a deadline fallback and a rows-free answer report nothing", () => {
    reportNonDeadlineDegradedAnswer({ isDegraded: true, jobs: rows, degradedReason: "deadline-fallback", serverTiming: 'poolcache;dur=1;desc="miss"' });
    reportNonDeadlineDegradedAnswer({ isDegraded: true, jobs: [], degradedReason: "pool-timeout", serverTiming: 'poolcache;dur=1;desc="miss"' });
    expect(vi.mocked(reportClientError)).not.toHaveBeenCalled();
  });
});
