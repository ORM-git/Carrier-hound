import { updateExistingJobs } from "./ingest";
import { deriveSeenMembership } from "../src/lib/ingestion/seenMembership";

function assert(c: boolean, m: string) { if (!c) { console.error("FAIL: " + m); process.exit(1); } console.log("PASS: " + m); }
function fakeDb(failIds: string[]): any {
  return { from: () => ({ update: () => ({ eq: async (_c: string, id: string) => ({ error: failIds.includes(id) ? { message: "boom" } : null }) }), upsert: async () => ({ error: null }) }) };
}
const stats = () => ({ updated: 0, failed: 0 }) as any;
const U = (id: string, j: string, source = "greenhouse") => ({ id, item: { source, source_job_id: j }, original: {} as any });

async function main() {
  let got: string[] = [];
  await updateExistingJobs(fakeDb(["bad"]), [U("ok", "a"), U("bad", "b")], stats(), false, 1, 5, (u) => got.push(u.id));
  assert(got.length === 1 && got[0] === "ok", "callback fires only for successful updates");

  let n = 0;
  const flaky: any = { from: () => ({ update: () => ({ eq: async () => ({ error: n++ === 0 ? { message: "t" } : null }) }), upsert: async () => ({ error: null }) }) };
  got = [];
  await updateExistingJobs(flaky, [U("r", "a")], stats(), false, 1, 5, (u) => got.push(u.id));
  assert(got.length === 1 && got[0] === "r", "a retry that succeeds is attributed once");

  const s = stats();
  await updateExistingJobs(fakeDb([]), [U("x", "a")], s, false, 1);
  assert(s.updated === 1, "without a callback behavior is unchanged");

  const resolved: any[] = [];
  await updateExistingJobs(fakeDb(["bad"]), [U("ok", "a"), U("bad", "b"), U("tw", "c", "greenhouse-board")], stats(), false, 1, 5,
    (u) => resolved.push({ id: u.id, source: u.item.source, source_job_id: u.item.source_job_id }));
  const m = deriveSeenMembership("greenhouse", ["a", "b", "c"].map((j) => ({ source: "greenhouse", source_job_id: j })), resolved);
  assert(m.jobIds.length === 1 && m.jobIds[0] === "ok" && m.unattributed === 2 && m.excludedForeignSource === 1, "end to end: updated, failed and board-twin rows give an honest membership");
}
main();
