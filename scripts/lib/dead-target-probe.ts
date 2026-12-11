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
 * provider's own list endpoint, and only a 404 or 410 counts as dead. A timeout, a 5xx, a 429, a
 * network error or any other answer means the target is alive or unknown, and the guard stays
 * quiet. Unknown shapes are never probed and never called dead.
 */

export type ProbeOutcome = "dead" | "alive" | "unknown";

/** Long enough for a healthy API, short enough that a hanging host cannot stall the gate. */
export const PROBE_TIMEOUT_MS = 6000;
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
    default:
      return null;
  }
}

/** Only a gone board is dead. Everything else, including no answer at all, is not evidence of death. */
export function classifyProbeStatus(status: number | null | undefined): ProbeOutcome {
  if (status === 404 || status === 410) return "dead";
  if (status === null || status === undefined) return "unknown";
  if (!Number.isInteger(status) || status <= 0) return "unknown";
  return "alive";
}

export type ProbeSubject = { id: string; type: string; target: string };
export type ProbeResult = { subject: ProbeSubject; outcome: ProbeOutcome; status: number | null; url: string | null };
export type Probe = (url: string, timeoutMs: number) => Promise<number | null>;

/** A status, or null when the probe did not get one (timeout, DNS, TLS, abort). Never throws. */
export const fetchStatusProbe: Probe = async (url, timeoutMs) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": "CareerMonkeBot/1.0 (+source-health)" },
    });
    return res.status;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Probes every subject, bounded. Results keep the input order so a caller's log stays readable.
 */
export async function probeTargets(
  subjects: ProbeSubject[],
  probe: Probe = fetchStatusProbe,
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
      const status = await probe(url, timeoutMs);
      out[i] = { subject, outcome: classifyProbeStatus(status), status, url };
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return out;
}

/** The targets the probe proved gone. Alive and unknown targets are not the guard's business. */
export function deadFromProbe(results: ProbeResult[]): ProbeSubject[] {
  return results.filter((r) => r.outcome === "dead").map((r) => r.subject);
}
