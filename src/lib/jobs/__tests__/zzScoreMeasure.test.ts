import { describe, it } from "vitest";
import { scoreJobRecommendation, type JobScoringCandidate } from "@/lib/jobs/recommendations";

const BASE = "https://careermonke.com/api/jobs/recommended";
async function rows(qs: string, pages = 3): Promise<JobScoringCandidate[]> {
  const out: JobScoringCandidate[] = [];
  for (let p = 1; p <= pages; p++) {
    const res = await fetch(`${BASE}?${qs}&page=${p}&pageSize=50`);
    const body: any = await res.json();
    for (const j of body.jobs || []) out.push(j as JobScoringCandidate);
    if (!body.hasNextPage) break;
  }
  return out;
}
const sc = (j: JobScoringCandidate, a: any) => Math.round(scoreJobRecommendation(j, a as any, Date.parse("2026-12-14T12:00:00Z")).score);

describe("score measurement", () => {
  it("sales reader", async () => {
    const jobs = await rows("location=Mumbai");
    const a = { roles: ["SDR", "BDR", "Account Executive"], categories: ["sales"], country: "India", countryCode: "IN", locations: ["Mumbai"], employmentTypes: ["full-time"], experienceLevel: "mid", remotePreference: "onsite" };
    const scored = jobs.map((j) => ({ j, s: sc(j, a) }));
    const at60 = scored.filter((r) => r.s >= 60);
    const acct = scored.filter((r) => /account|accounting/i.test(String(r.j.title)));
    console.log(`SALES rows=${jobs.length} at60=${at60.length} acctRows=${acct.length}`);
    console.log("SALES-ACCT " + acct.slice(0, 6).map((r) => `${r.s}|${String(r.j.title).slice(0, 40)}`).join(" ;; "));
    console.log("SALES-TOP " + [...scored].sort((x, y) => y.s - x.s).slice(0, 6).map((r) => `${r.s}|${String(r.j.title).slice(0, 40)}`).join(" ;; "));
  }, 120000);

  it("entry reader", async () => {
    const jobs = await rows("location=Mumbai");
    const a = { roles: ["Software Engineer"], categories: ["engineering"], country: "India", countryCode: "IN", locations: ["Mumbai"], employmentTypes: ["full-time"], experienceLevel: "entry", remotePreference: "onsite" };
    const scored = jobs.map((j) => ({ j, s: sc(j, a) }));
    const zero = scored.filter((r) => r.s === 0);
    const sen = scored.filter((r) => /\b(senior|sr\.?|lead|staff|principal)\b/i.test(String(r.j.title)));
    console.log(`ENTRY rows=${jobs.length} zeroed=${zero.length} seniorTitles=${sen.length}`);
    console.log("ENTRY-SENIOR " + sen.slice(0, 8).map((r) => `${r.s}|${String(r.j.title).slice(0, 40)}`).join(" ;; "));
    console.log("ENTRY-ZEROED " + zero.slice(0, 6).map((r) => `${String(r.j.title).slice(0, 40)}`).join(" ;; "));
  }, 120000);
});
