/**
 * Offline test for the WordPress REST job-list adapter. Fixtures are synthetic. Run: npx tsx scripts/test-wpjobs-adapter.ts
 */
import assert from "assert";
import { WpJobsAdapter } from "./adapters/wpjobs";

const past = "2020-01-01 00:00:00";
const future = "2099-01-01 00:00:00";
const post = (o: any) => ({ id: 1, status: "publish", date: "2026-11-01T10:00:00", date_gmt: "2026-11-01T04:30:00", link: "https://acme.example/career/a/", title: { rendered: "Backend Engineer" }, content: { rendered: "<p>Build things</p>" }, meta: {}, ...o });
const BASES: Record<string, { body: any; pages?: string }> = {
  "https://acme.example/wp-json/wp/v2/awsm_job_openings?per_page=100&_embed=1": {
    body: [
      post({ id: 1, meta: { awsm_job_expiry: future } }),
      post({ id: 2, title: { rendered: "Old &amp; Gone" }, link: "https://acme.example/career/b/", meta: { awsm_job_expiry: past } }),
      post({ id: 3, title: { rendered: "Elsewhere" }, link: "https://evil.example/career/c/" }),
      post({ id: 4, status: "draft", title: { rendered: "Draft" }, link: "https://acme.example/career/d/" }),
      post({ id: 1, title: { rendered: "Backend Engineer" } }),
      post({ id: 5, title: { rendered: "Designer" }, link: "https://jobs.acme.example/career/e/" }),
    ],
  },
  "https://wpm.example/wp-json/wp/v2/job-listings?per_page=100&_embed=1": {
    body: [
      post({ id: 7, link: "https://wpm.example/job/x/", meta: { _job_location: "Pune, India", _remote_position: "0", _filled: "0" }, _embedded: { "wp:term": [[{ taxonomy: "job_listing_type", name: "Full Time" }]] } }),
      post({ id: 8, title: { rendered: "Filled Job" }, link: "https://wpm.example/job/y/", meta: { _filled: "1" } }),
      post({ id: 9, title: { rendered: "Remote Role" }, link: "https://wpm.example/job/z/", meta: { _remote_position: "1" } }),
    ],
  },
  "https://cust.example/wp-json/wp/v2/jobpost?per_page=100&_embed=1": { body: [post({ id: 11, link: "https://cust.example/jobpost/qa/" })] },
  "https://ent.example/wp-json/wp/v2/jobpost?per_page=100&_embed=1": { body: [post({ id: 21, title: { rendered: "Marketing &#038; Growth Lead &#8211; Pune" }, link: "https://ent.example/jobpost/m/", meta: { _job_location: "R&amp;D Hub" } })] },
  "https://empty.example/wp-json/wp/v2/job-listings?per_page=100&_embed=1": { body: [] },
  "https://big.example/wp-json/wp/v2/job-listings?per_page=100&_embed=1": { body: [post({})], pages: "2" },
  "https://broken.example/wp-json/wp/v2/job-listings?per_page=100&_embed=1": { body: { code: "rest_no_route" } },
};
globalThis.fetch = (async (input: any) => {
  const u = String(input);
  if (u.endsWith("/robots.txt")) return new Response("User-agent: *\nDisallow: /private/\n", { status: 200 });
  const b = BASES[u];
  if (b) return new Response(JSON.stringify(b.body), { status: 200, headers: { "content-type": "application/json", "x-wp-totalpages": b.pages || "1" } });
  return new Response("not mocked", { status: 404 });
}) as any;
const src = (name: string, target: string) => ({ id: "x", name, type: "wpjobs" as any, target, enabled: false });

(async () => {
  const jobs = await new WpJobsAdapter().fetchJobs(src("Acme", "acme.example/awsm_job_openings"));
  assert.deepStrictEqual(jobs.map((j) => j.title).sort(), ["Backend Engineer", "Designer"], "expired, off-host, draft and duplicate posts are dropped");
  const be = jobs.find((j) => j.title === "Backend Engineer")!;
  assert.strictEqual(be.apply_url, "https://acme.example/career/a/");
  assert.strictEqual(be.company, "Acme");
  assert.strictEqual(be.location, "Unspecified", "no location is invented");
  assert.strictEqual(be.salary_min, null);
  assert.strictEqual(be.posted_at && be.posted_at.slice(0, 16), "2026-11-01T04:30", "date_gmt is used as UTC");
  assert.strictEqual(be.expires_at && be.expires_at.slice(0, 4), "2099");
  assert.ok(jobs.find((j) => j.title === "Designer")!.apply_url.startsWith("https://jobs.acme.example/"), "subdomain of the employer is allowed");
  assert.strictEqual(new Set(jobs.map((j) => j.source_job_id)).size, 2);

  const wpm = await new WpJobsAdapter().fetchJobs(src("Wpm", "wpm.example/job-listings"));
  assert.strictEqual(wpm.length, 2, "filled job dropped");
  assert.strictEqual(wpm.find((j) => j.title === "Backend Engineer")!.location, "Pune, India");
  assert.strictEqual(wpm.find((j) => j.title === "Remote Role")!.remote, true);
  assert.strictEqual(wpm.find((j) => j.title === "Backend Engineer")!.job_type, "full-time");
  assert.strictEqual(wpm.find((j) => j.title === "Remote Role")!.job_type, null);

  assert.strictEqual((await new WpJobsAdapter().fetchJobs(src("C", "cust.example/jobpost"))).length, 1, "employer-specific post type from the fixed list works");
  const ent = await new WpJobsAdapter().fetchJobs(src("Ent", "ent.example/jobpost"));
  assert.strictEqual(ent[0].title, "Marketing & Growth Lead \u2013 Pune", "HTML entities in titles are decoded");
  assert.strictEqual(ent[0].location, "R&D Hub");
  assert.deepStrictEqual(await new WpJobsAdapter().fetchJobs(src("E", "empty.example/job-listings")), [], "a valid empty list is an empty board");
  await assert.rejects(() => new WpJobsAdapter().fetchJobs(src("B", "big.example/job-listings")), /more than 100/, "pagination is a loud failure");
  await assert.rejects(() => new WpJobsAdapter().fetchJobs(src("X", "broken.example/job-listings")), /not a post list/, "an error body must throw, never return []");
  for (const bad of ["https://acme.example/awsm_job_openings", "acme.example/posts", "acme.example", "acme.example/job_listing?x=1", "acme.example:8080/job_listing"]) {
    await assert.rejects(() => new WpJobsAdapter().fetchJobs(src("B", bad)), /bad target/, `bad target ${bad}`);
  }
  console.log("wpjobs adapter test: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
