/**
 * Dead-target probe (issues-doc row 35, corrected shape).
 *
 * job_fetch_evidence records a failed fetch as completeness_reason = "page_error" and does not
 * store the HTTP code, so the evidence alone cannot tell a 404 from a timeout. Treating every
 * persistent failure as a dead target is wrong in the expensive direction: 141 SmartRecruiters
 * boards were failing on the 60s per-board budget while their public APIs answered 200 with 15
 * and 55 postings. A guard that calls a slow board dead pages someone about a board that works.
 *
 * So the guard probes the failing set instead of guessing: one request per failing board to the
 * provider's own list endpoint, and only a 404 or a 410 counts as dead. A timeout, a 5xx, a 429, a
 * network error or any other answer means the target is alive or unknown, and the guard stays
 * quiet. Unknown shapes are never probed and never called dead.
 *
 * The probe goes through the repo's own polite-fetch helper, so it obeys the same robots.txt rules,
 * the same 1-request-per-second-per-domain pacing and the same user agent as every adapter. Probing
 * six boards on one host is not six requests at once: the helper's per-domain queue serialises them.
 */

import { politeFetch } from "../utils/polite-fetch";

/**
 * `blocked` is its own answer, not a shade of `alive` (21 Dec). A 403 is what a Rippling board behind the bot challenge
 * returns, and 52 of them were being counted as "new failures" by a gate that could not tell them from a dead board: they
 * are neither dead nor working, and the honest word is "we were not allowed to look". 429 is the same shape - throttled,
 * ask again later - and neither says anything about whether the board exists.
 */
export type ProbeOutcome = "dead" | "alive" | "blocked" | "unknown";

/** Long enough for a healthy API, short enough that a hanging host cannot stall the gate. */
export const PROBE_TIMEOUT_MS = 8000;
export const PROBE_CONCURRENCY = 6;

/**
 * The provider's own list endpoint, exactly as the matching adapter calls it, with the page size
 * cut to one where the endpoint takes one: the probe asks "does this board exist", not "what is
 * on it". Types without a known endpoint shape return null and are never called dead.
 */
export function probeUrlFor(type: string, target: string): string | null {
  const slug = String(target ?? "").trim();
  if (!slug) return null;
  const enc = encodeURIComponent(slug);
  switch (String(type ?? "").trim().toLowerCase()) {
    case "greenhouse":
      return `https://boards-api.greenhouse.io/v1/boards/${enc}/jobs?content=false`;
    case "ashby":
      return `https://api.ashbyhq.com/posting-api/job-board/${enc}`;
    case "lever":
      return `https://api.lever.co/v0/postings/${enc}?mode=json`;
    case "smartrecruiters":
      return `https://api.smartrecruiters.com/v1/companies/${enc}/postings?limit=1&offset=0`;
    case "workable":
      return `https://apply.workable.com/api/v1/widget/accounts/${enc}`;
    case "recruitee":
      return `https://${enc}.recruitee.com/api/offers/`;
    case "breezy":
      return `https://${enc}.breezy.hr/json`;
    case "teamtailor":
      return `https://${enc}.teamtailor.com/jobs.rss`;
    case "bamboohr":
      return `https://${enc}.bamboohr.com/careers/list`;
    case "personio":
      return `https://${enc}.jobs.personio.de/xml`;
    case "manatal":
      return `https://api.manatal.com/open/v3/career-page/${enc}/jobs/?page_size=1&page=1`;
    case "comeet":
      return `https://www.comeet.com/jobs/${enc}`;
    case "careerplug":
      return `https://${enc}.careerplug.com/jobs`;
    // 52 of the 60 targets the gate could not look at on 21 Dec were Rippling boards behind the bot challenge. This
    // endpoint answers 200 for a live board and 404 for one that is gone, so those boards stop being re-reported as
    // "new" every run - and a challenge still reads as `blocked`, never as dead.
    case "rippling":
      return `https://api.rippling.com/platform/api/ats/v1/board/${enc}/jobs`;
    default:
      return null;
  }
}

/**
 * Only a gone board is dead. Everything else, including no answer at all, is not evidence of death.
 */
export function classifyProbeStatus(status: number | null | undefined): ProbeOutcome {
  if (status === 404 || status === 410) return "dead";
  // A challenge or a throttle: the board was not read, so nothing here is evidence about it. Not dead, and not alive.
  if (status === 403 || status === 429) return "blocked";
  if (status === null || status === undefined) return "unknown";
  if (!Number.isInteger(status) || status <= 0) return "unknown";
  return "alive";
}

/**
 * Some vendors answer 200 for a board that does not exist, so the status alone would call a deleted
 * board alive. SmartRecruiters returns `{"totalFound":0,"content":[]}` for a slug that never
 * existed, which is also what a real company with no open roles returns: the two cannot be told
 * apart, so that answer is "unknown" and never "dead". This is the honest limit of a probe against
 * this API, and it is stated here rather than hidden in a comment on a caller.
 */
export function probeBodyIsEmpty(type: string, body: unknown): boolean {
  const t = String(type ?? "").trim().toLowerCase();
  if (t !== "smartrecruiters") return false;
  if (body === null || typeof body !== "object") return true;
  const b = body as { totalFound?: unknown; content?: unknown };
  if (typeof b.totalFound === "number") return b.totalFound <= 0;
  if (Array.isArray(b.content)) return b.content.length === 0;
  return false;
}

/** Status plus the vendor's answer: the two together decide, because the status alone cannot. */
export function classifyProbe(type: string, status: number | null | undefined, body: unknown): ProbeOutcome {
  const byStatus = classifyProbeStatus(status);
  if (byStatus !== "alive") return byStatus;
  if (probeBodyIsEmpty(type, body)) return "unknown";
  return "alive";
}

/** Recovers the status from politeFetch's error text, since it throws instead of returning a 404. */
export function statusFromPoliteError(error: unknown): number | null {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const match = /\bHTTP error (\d{3})\b/.exec(message);
  return match ? Number(match[1]) : null;
}

export type ProbeSubject = { id: string; type: string; target: string };
export type ProbeAnswer = { status: number | null; body: unknown };
export type ProbeResult = { subject: ProbeSubject; outcome: ProbeOutcome; status: number | null; url: string | null };
export type Probe = (url: string, timeoutMs: number) => Promise<ProbeAnswer>;

/**
 * One polite request. robots.txt and the per-domain pace come from politeFetch, so this cannot
 * burst a host even when several probes are in flight: the helper's queue paces them.
 */
export const politeProbe: Probe = async (url, timeoutMs) => {
  try {
    const res = await politeFetch(url, { timeoutMs, retries: 0 });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: res.status, body };
  } catch (error) {
    return { status: statusFromPoliteError(error), body: null };
  }
};

/**
 * Probes every subject, bounded. Results keep the input order so a caller's log stays readable.
 */
export async function probeTargets(
  subjects: ProbeSubject[],
  probe: Probe = politeProbe,
  opts: { timeoutMs?: number; concurrency?: number } = {}
): Promise<ProbeResult[]> {
  const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? PROBE_CONCURRENCY, subjects.length || 1));
  const out: ProbeResult[] = new Array(subjects.length);
  let next = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const i = next++;
      if (i >= subjects.length) return;
      const subject = subjects[i];
      const url = probeUrlFor(subject.type, subject.target);
      if (!url) {
        out[i] = { subject, outcome: "unknown", status: null, url: null };
        continue;
      }
      const answer = await probe(url, timeoutMs);
      out[i] = { subject, outcome: classifyProbe(subject.type, answer.status, answer.body), status: answer.status, url };
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return out;
}

/** The targets the probe proved gone. Alive and unknown targets are not the guard's business. */
export function deadFromProbe(results: ProbeResult[]): ProbeSubject[] {
  return results.filter((r) => r.outcome === "dead").map((r) => r.subject);
}
