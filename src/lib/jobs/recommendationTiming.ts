import { createLogger } from "@/lib/observability/logger";

/** Wall durations, NOT CPU time. No URL, query, identity, profile or job content enters logs. */
export function recommendationTiming(ray: string | null, now = () => performance.now()) {
  const requestId = crypto.randomUUID();
  const cfRay = ray && /^[a-f0-9]{16,32}-[A-Z]{3}$/.test(ray) ? ray : undefined;
  const log = createLogger({ level: "info", context: { route: "/api/jobs/recommended", requestId, ...(cfRay ? { cfRay } : {}) } });
  const started = now();
  let stage = "setup";
  let stageStarted = started;
  const durations: Record<string, number> = {};
  const counts: Record<string, number> = {};
  // One finish per request. The deadline path emits it while the handler is still running, so a handler that
  // settles afterwards must not emit a second one with a different status.
  let finished = false;
  const elapsed = (from: number) => Math.round(Math.max(0, now() - from) * 100) / 100;
  // A stage can repeat (e.g. one db + scoring pass per candidate chunk): wall times add up.
  const add = (into: Record<string, number>, key: string, value: number) => {
    into[key] = Math.round(((into[key] ?? 0) + value) * 100) / 100;
  };
  function emit(event: string, status?: number) {
    try { log.info("recommended_request_timing", { event, stage, ...durations, ...counts, totalWallMs: elapsed(started), ...(status ? { status } : {}) }); }
    catch { /* Telemetry never changes the response. */ }
  }
  emit("start");
  return {
    requestId,
    begin(next: "db" | "hydrate" | "scoring" | "format") {
      add(durations, `${stage}WallMs`, elapsed(stageStarted));
      stage = next;
      stageStarted = now();
      emit("stage_start"); // Survives in logs even when the runtime kills the next stage.
    },
    rows(kind: "candidateRows" | "rankedRows" | "returnedRows", value: number) {
      counts[kind] = Number.isSafeInteger(value) && value >= 0 ? value : 0;
    },
    finish(status: number) {
      if (finished) return;
      finished = true;
      add(durations, `${stage}WallMs`, elapsed(stageStarted));
      emit("finish", status);
    },
  };
}
