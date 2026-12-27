/**
 * Offline test for the SuccessFactors Career Site Builder adapter. Fixtures are trimmed LIVE copies (jobs.atos.net and
 * jobs.heromotocorp.com search pages, 2026-12-02). Run: npx tsx scripts/test-successfactors-adapter.ts
 */
import assert from "assert";
import { SuccessFactorsAdapter, parseSfDate, parseSfRows, parseSfTiles, parseSfTotal, parseSfDetail, SF_DUMMY_TITLE } from "./adapters/successfactors";
import { lastRequestByDomain } from "./utils/polite-fetch";

const ATOS0 = "<html><body>Results <b>1 - 2</b> of <b>3</b><table><tbody><tr class=\"data-row\">\n                                                <td class=\"colTitle\" headers=\"hdrTitle\">\n\t\t\t\t\t\t\t\t\t\t\t\t\t<span class=\"jobTitle hidden-phone\">\n\t\t\t\t\t\t\t\t\t\t\t\t\t\t<a href=\"/job/Rennes-Tech-Lead-Java-Angular-%28HF%29/1453927033/\" class=\"jobTitle-link\">Tech Lead Java / Angular (H/F)</a>\n\t\t\t\t\t\t\t\t\t\t\t\t\t</span>\n                                                    <div class=\"jobdetail-phone visible-phone\">\n                                                                    <span class=\"jobTitle visible-phone\">\n                                                                        <a class=\"jobTitle-link\" href=\"/job/Rennes-Tech-Lead-Java-Angular-%28HF%29/1453927033/\">Tech Lead Java / Angular (H/F)</a>\n                                                                    </span>\n                                                                    <span class=\"jobLocation visible-phone\">\n        \n        <span class=\"jobLocation\">\n            Rennes, FR\n            \n        </span></span>\n                                                                    <span class=\"jobDate visible-phone\">Dec 2, 2026\n\t\t\t\t\t\t\t\t\t\t\t\t\t                </span>\n                                                    </div>\n                                                </td>\n\t\t\t\t\t\t\t\t\t\t\t<td class=\"colLocation hidden-phone\" headers=\"hdrLocation\">\n        \n        <span class=\"jobLocation\">\n            Rennes, FR\n            \n        </span>\n\t\t\t\t\t\t\t\t\t\t\t</td>\n\t\t\t\t\t\t\t\t\t\t\t<td class=\"colDate hidden-phone\" nowrap=\"nowrap\" headers=\"hdrDate\">\n\t\t\t\t\t\t\t\t\t\t\t\t<span class=\"jobDate\">Dec 2, 2026\n\t\t\t\t\t\t\t\t\t\t\t\t</span>\n\t\t\t\t\t\t\t\t\t\t\t</td>\n                            </tr><tr class=\"data-row\">\n                                                <td class=\"colTitle\" headers=\"hdrTitle\">\n\t\t\t\t\t\t\t\t\t\t\t\t\t<span class=\"jobTitle hidden-phone\">\n\t\t\t\t\t\t\t\t\t\t\t\t\t\t<a href=\"/job/Rennes-D%C3%A9veloppeur-Full-Stack-Java-%28HF%29/1453973233/\" class=\"jobTitle-link\">D\u00e9veloppeur Full Stack Java (H/F)</a>\n\t\t\t\t\t\t\t\t\t\t\t\t\t</span>\n                                                    <div class=\"jobdetail-phone visible-phone\">\n                                                                    <span class=\"jobTitle visible-phone\">\n                                                                        <a class=\"jobTitle-link\" href=\"/job/Rennes-D%C3%A9veloppeur-Full-Stack-Java-%28HF%29/1453973233/\">D\u00e9veloppeur Full Stack Java (H/F)</a>\n                                                                    </span>\n                                                                    <span class=\"jobLocation visible-phone\">\n        \n        <span class=\"jobLocation\">\n            Rennes, FR\n            \n        </span></span>\n                                                                    <span class=\"jobDate visible-phone\">Dec 2, 2026\n\t\t\t\t\t\t\t\t\t\t\t\t\t                </span>\n                                                    </div>\n                                                </td>\n\t\t\t\t\t\t\t\t\t\t\t<td class=\"colLocation hidden-phone\" headers=\"hdrLocation\">\n        \n        <span class=\"jobLocation\">\n            Rennes, FR\n            \n        </span>\n\t\t\t\t\t\t\t\t\t\t\t</td>\n\t\t\t\t\t\t\t\t\t\t\t<td class=\"colDate hidden-phone\" nowrap=\"nowrap\" headers=\"hdrDate\">\n\t\t\t\t\t\t\t\t\t\t\t\t<span class=\"jobDate\">Dec 2, 2026\n\t\t\t\t\t\t\t\t\t\t\t\t</span>\n\t\t\t\t\t\t\t\t\t\t\t</td>\n                            </tr></tbody></table></body></html>";
const ATOS1 = "<html><body>Results <b>3 - 3</b> of <b>3</b><table><tbody><tr class=\"data-row\">\n                                                <td class=\"colTitle\" headers=\"hdrTitle\">\n\t\t\t\t\t\t\t\t\t\t\t\t\t<span class=\"jobTitle hidden-phone\">\n\t\t\t\t\t\t\t\t\t\t\t\t\t\t<a href=\"/job/Les-Clayes-sous-Bois-Stage-R%C3%A9dacteur-Technique-IAM-%28HF%29/1453892733/\" class=\"jobTitle-link\">Stage - R\u00e9dacteur Technique IAM (H/F)</a>\n\t\t\t\t\t\t\t\t\t\t\t\t\t</span>\n                                                    <div class=\"jobdetail-phone visible-phone\">\n                                                                    <span class=\"jobTitle visible-phone\">\n                                                                        <a class=\"jobTitle-link\" href=\"/job/Les-Clayes-sous-Bois-Stage-R%C3%A9dacteur-Technique-IAM-%28HF%29/1453892733/\">Stage - R\u00e9dacteur Technique IAM (H/F)</a>\n                                                                    </span>\n                                                                    <span class=\"jobLocation visible-phone\">\n        \n        <span class=\"jobLocation\">\n            Les Clayes-sous-Bois, FR\n            \n        </span></span>\n                                                                    <span class=\"jobDate visible-phone\">Dec 2, 2026\n\t\t\t\t\t\t\t\t\t\t\t\t\t                </span>\n                                                    </div>\n                                                </td>\n\t\t\t\t\t\t\t\t\t\t\t<td class=\"colLocation hidden-phone\" headers=\"hdrLocation\">\n        \n        <span class=\"jobLocation\">\n            Les Clayes-sous-Bois, FR\n            \n        </span>\n\t\t\t\t\t\t\t\t\t\t\t</td>\n\t\t\t\t\t\t\t\t\t\t\t<td class=\"colDate hidden-phone\" nowrap=\"nowrap\" headers=\"hdrDate\">\n\t\t\t\t\t\t\t\t\t\t\t\t<span class=\"jobDate\">Dec 2, 2026\n\t\t\t\t\t\t\t\t\t\t\t\t</span>\n\t\t\t\t\t\t\t\t\t\t\t</td>\n                            </tr></tbody></table></body></html>";
const HERO = "<html><body>Results <b>1 - 2</b> of <b>2</b><table><tbody><tr class=\"data-row\">\n                                                <td class=\"colTitle\" headers=\"hdrTitle\">\n\t\t\t\t\t\t\t\t\t\t\t\t\t<span class=\"jobTitle hidden-phone\">\n\t\t\t\t\t\t\t\t\t\t\t\t\t\t<a href=\"/job/Gurgaon-EXECUTIVE-HERO-CONNECT-HR-122015/1371177566/\" class=\"jobTitle-link\">EXECUTIVE-HERO CONNECT</a>\n\t\t\t\t\t\t\t\t\t\t\t\t\t</span>\n                                                    <div class=\"jobdetail-phone visible-phone\">\n                                                                    <span class=\"jobTitle visible-phone\">\n                                                                        <a class=\"jobTitle-link\" href=\"/job/Gurgaon-EXECUTIVE-HERO-CONNECT-HR-122015/1371177566/\">EXECUTIVE-HERO CONNECT</a>\n                                                                    </span>\n                                                                    <span class=\"jobLocation visible-phone\">\n        \n        <span class=\"jobLocation\">\n            Gurgaon, HR, IN, 122015\n            \n        </span></span>\n                                                                    <span class=\"jobDate visible-phone\">2 Dec 2026\n\t\t\t\t\t\t\t\t\t\t\t\t\t                </span>\n                                                                    <span class=\"jobDistance visible-phone\">0.00 km</span>\n                                                    </div>\n                                                </td>\n\t\t\t\t\t\t\t\t\t\t\t<td class=\"colDepartment hidden-phone\" headers=\"hdrDepartment\">\n\t\t\t\t\t\t\t\t\t\t\t\t<span class=\"jobDepartment\">DIGITAL &amp; INFORMATION TECHNOLOGIES</span>\n\t\t\t\t\t\t\t\t\t\t\t</td>\n\t\t\t\t\t\t\t\t\t\t\t<td class=\"colLocation hidden-phone\" headers=\"hdrLocation\">\n        \n        <span class=\"jobLocation\">\n            Gurgaon, HR, IN, 122015\n            \n        </span>\n\t\t\t\t\t\t\t\t\t\t\t</td>\n\t\t\t\t\t\t\t\t\t\t\t<td class=\"colDate hidden-phone\" nowrap=\"nowrap\" headers=\"hdrDate\">\n\t\t\t\t\t\t\t\t\t\t\t\t<span class=\"jobDate\">2 Dec 2026\n\t\t\t\t\t\t\t\t\t\t\t\t</span>\n\t\t\t\t\t\t\t\t\t\t\t</td>\n\t\t\t\t\t\t\t\t\t<td class=\"hidden-phone\"></td>\n                            </tr><tr class=\"data-row\">\n                                                <td class=\"colTitle\" headers=\"hdrTitle\">\n\t\t\t\t\t\t\t\t\t\t\t\t\t<span class=\"jobTitle hidden-phone\">\n\t\t\t\t\t\t\t\t\t\t\t\t\t\t<a href=\"/job/Neemrana-Team-Manager-Functional-Quality-%28Frame%29-RJ-301705/1371173266/\" class=\"jobTitle-link\">Team Manager- Functional Quality (Frame)</a>\n\t\t\t\t\t\t\t\t\t\t\t\t\t</span>\n                                                    <div class=\"jobdetail-phone visible-phone\">\n                                                                    <span class=\"jobTitle visible-phone\">\n                                                                        <a class=\"jobTitle-link\" href=\"/job/Neemrana-Team-Manager-Functional-Quality-%28Frame%29-RJ-301705/1371173266/\">Team Manager- Functional Quality (Frame)</a>\n                                                                    </span>\n                                                                    <span class=\"jobLocation visible-phone\">\n        \n        <span class=\"jobLocation\">\n            Neemrana, RJ, IN, 301705\n            \n        </span></span>\n                                                                    <span class=\"jobDate visible-phone\">2 Dec 2026\n\t\t\t\t\t\t\t\t\t\t\t\t\t                </span>\n                                                                    <span class=\"jobDistance visible-phone\">0.00 km</span>\n                                                    </div>\n                                                </td>\n\t\t\t\t\t\t\t\t\t\t\t<td class=\"colDepartment hidden-phone\" headers=\"hdrDepartment\">\n\t\t\t\t\t\t\t\t\t\t\t\t<span class=\"jobDepartment\">PLANT OPERATIONS</span>\n\t\t\t\t\t\t\t\t\t\t\t</td>\n\t\t\t\t\t\t\t\t\t\t\t<td class=\"colLocation hidden-phone\" headers=\"hdrLocation\">\n        \n        <span class=\"jobLocation\">\n            Neemrana, RJ, IN, 301705\n            \n        </span>\n\t\t\t\t\t\t\t\t\t\t\t</td>\n\t\t\t\t\t\t\t\t\t\t\t<td class=\"colDate hidden-phone\" nowrap=\"nowrap\" headers=\"hdrDate\">\n\t\t\t\t\t\t\t\t\t\t\t\t<span class=\"jobDate\">2 Dec 2026\n\t\t\t\t\t\t\t\t\t\t\t\t</span>\n\t\t\t\t\t\t\t\t\t\t\t</td>\n\t\t\t\t\t\t\t\t\t<td class=\"hidden-phone\"></td>\n                            </tr></tbody></table></body></html>";
const TILES = "<html><body>Results 1 - 2 of 3 Jobs <ul><li class=\"job-tile job-id-101\" data-url=\"/job/X-101/101/\" data-row-index=\"1\"><div><span role=\"heading\"><a class=\"jobTitle-link fontcolor\" data-focus-tile=\".job-id-101\" href=\"/job/X-101/101/\">\n Strategic Account Manager &amp; Co\n </a></span><div id=\"job-101-desktop-section-location-value\">Virtual, North Carolina, United States\n</div><div id=\"job-101-desktop-section-date-value\">Dec 2, 2026\n</div><div id=\"job-101-desktop-section-dept-value\">Sales\n</div><div id=\"job-101-tablet-section-location-value\">dup</div></div><a class=\"jobTitle-link\" href=\"/job/X-101/101/\">dup</a></li><li class=\"job-tile job-id-102\" data-url=\"/job/X-102/102/\" data-row-index=\"1\"><div><span role=\"heading\"><a class=\"jobTitle-link fontcolor\" data-focus-tile=\".job-id-102\" href=\"/job/X-102/102/\">\n Consultant AMS (m/w/d)\n </a></span><div id=\"job-102-desktop-section-location-value\">Leipzig, DE\n</div><div id=\"job-102-tablet-section-location-value\">dup</div></div><a class=\"jobTitle-link\" href=\"/job/X-102/102/\">dup</a></li></ul></body></html>";
const TILES1 = "<html><body>Results 3 - 3 of 3 Jobs <ul><li class=\"job-tile job-id-103\" data-url=\"/job/X-103/103/\" data-row-index=\"1\"><div><span role=\"heading\"><a class=\"jobTitle-link fontcolor\" data-focus-tile=\".job-id-103\" href=\"/job/X-103/103/\">\n Engineer\n </a></span><div id=\"job-103-desktop-section-location-value\">Paris, France\n</div><div id=\"job-103-desktop-section-date-value\">2 Dec 2026\n</div><div id=\"job-103-tablet-section-location-value\">dup</div></div><a class=\"jobTitle-link\" href=\"/job/X-103/103/\">dup</a></li></ul></body></html>";
// Detail page fixture: the body lives in a <span class="jobdescription"> (live shape on every tenant measured),
// with a nested <div> inside it so the close is found by span depth, not by the first </div>.
const DETAIL = (body: string) => `<html><body><div class="col-xs-12"><span class="jobdescription">${body}</span></div><p class="job-location"></p></body></html>`;
const DETAIL_OK = DETAIL("<p>" + "A".repeat(600) + "</p><div><p>Nested requirements</p></div>");
const detailCalls: string[] = [];
let locOverride: string | null = null;
let hero: "ok" | "blank" | "short" = "ok";
const robotsCalls: string[] = [];
const prev = globalThis.fetch;
globalThis.fetch = (async (input: any) => {
  const u = String(input);
  if (u.endsWith("/robots.txt")) robotsCalls.push(u);
  if (u.endsWith("/robots.txt")) return new Response("User-agent: *\nDisallow: /talentcommunity/\n", { status: 200 });
  if (u === "https://jobs.atos.net/search/?q=&startrow=0") return new Response(ATOS0, { status: 200 });
  if (u === "https://jobs.atos.net/search/?q=&startrow=2") return new Response(ATOS1, { status: 200 });
  if (u === "https://jobs.heromotocorp.com/search/?q=&startrow=0") return new Response(locOverride ? HERO.replace(/(<span class="jobLocation">\s*)[^<\n]*?(\s*\n)/g, (_m, a, b) => a + locOverride + b) : hero === "ok" ? HERO : hero === "blank" ? "<html>rendered client side</html>" : HERO.replace("of <b>2</b>", "of <b>5</b>"), { status: 200 });
  if (u === "https://jobs.heromotocorp.com/search/?q=&startrow=2") return new Response("<html><body>Results <b>3 - 3</b> of <b>5</b><table></table></body></html>", { status: 200 });
  if (u.includes("/job/")) { detailCalls.push(u); return new Response(DETAIL_OK, { status: 200 }); }
  if (u === "https://jobs.tiles.example/search/?q=&startrow=0") return new Response(TILES, { status: 200 });
  if (u === "https://jobs.tiles.example/search/?q=&startrow=2") return new Response(TILES1, { status: 200 });
  return new Response("not mocked", { status: 404 });
}) as any;
const src = (name: string, target: string) => ({ id: "x", name, type: "successfactors" as any, target, enabled: false });

(async () => {
  assert.equal(parseSfRows(ATOS0).length, 2);
  assert.equal(parseSfTotal(ATOS0), 3);
  assert.equal(parseSfDate("Dec 2, 2026"), "2026-12-02T00:00:00.000Z");
  assert.equal(parseSfDate("2 Dec 2026"), "2026-12-02T00:00:00.000Z");
  assert.equal(parseSfDate(""), null);
  const rep = { pages: [] as any[], reportedTotal: null as number | null };
  const jobs = await new SuccessFactorsAdapter().fetchJobs(src("Atos", "jobs.atos.net"), { report: rep });
  assert.equal(jobs.length, 3, "walks two pages by rows returned");
  assert.equal(rep.reportedTotal, 3);
  assert.equal(jobs[0].company, "Atos");
  assert.equal(jobs[0].country_code, "FR");
  assert.ok(jobs[0].apply_url.startsWith("https://jobs.atos.net/job/"));
  assert.ok(jobs[0].posted_at, "date from the page");
  assert.ok((jobs[0].description || "").length > 400 && (jobs[0].description || "").includes("Nested requirements"), "body comes from the posting page");
  assert.strictEqual(detailCalls.length, 3, "one detail request per posting on a board with no stored bodies");
  assert.ok(jobs.every((j) => j.salary_min === null && j.salary_text === null));
  assert.ok(robotsCalls.includes("https://jobs.atos.net/robots.txt") && !robotsCalls.includes("https://atos.net/robots.txt"), "robots.txt is read from the tenant host, not the registrable domain");
  // A stored body is reused and never re-fetched. A stored stub IS fetched now (23 Dec 2026): it used to be counted as
  // backlog and skipped, which is how 16.0% of the corpus ended up with no description and no run ever reaching it.
  // The row with no stored row at all is fetched first, because new work comes before work on stored rows.
  detailCalls.length = 0;
  lastRequestByDomain.clear();
  const known = new Map<string, any>([
    ["jobs-atos-net-1453927033", { description: "C".repeat(600) }],
    ["jobs-atos-net-1453973233", { description: "short" }],
  ]);
  const reuse = await new SuccessFactorsAdapter().fetchJobs(src("Atos", "jobs.atos.net"), { knownJobs: known } as any);
  assert.strictEqual(reuse.length, 3);
  assert.strictEqual(detailCalls.length, 2, "the unseen posting and the stored stub are both fetched, the stored body is not");
  assert.ok(detailCalls[0].includes("1453892733"), "the unseen posting is fetched first, before work on stored rows");
  assert.ok(detailCalls[1].includes("1453973233"), "then the stored row whose body is a stub");
  assert.strictEqual(reuse.find((j) => j.source_job_id === "jobs-atos-net-1453927033")!.description, "", "a stored body is not re-emitted");

  const h = await new SuccessFactorsAdapter().fetchJobs(src("Hero MotoCorp", "jobs.heromotocorp.com"));
  assert.equal(h.length, 2);
  console.log("hero country:", h[0].country_code);
  // US/Indian region codes are not countries: no raw last-token guessing
  for (const [loc, want] of [["Los Angeles, CA", null], ["Atlanta, GA", null], ["Chicago, IL", null], ["Indianapolis, IN", null], ["Mumbai, MH", null], ["Irving, TX", null], ["Paris, France", "FR"]] as const) {
    locOverride = loc;
    const noDetails = new SuccessFactorsAdapter();
    noDetails.maxDetailFetchesPerBoard = 0;
    const r = await noDetails.fetchJobs(src("Hero MotoCorp", "jobs.heromotocorp.com"));
    const got = r[0].country_code;
    assert.ok(got === want || (want === null && !["CA", "GA", "IL", "IN", "MH", "TX"].includes(got as string)), `${loc} -> ${got}`);
  }
  locOverride = null;
  hero = "blank";
  await assert.rejects(() => new SuccessFactorsAdapter().fetchJobs(src("Hero MotoCorp", "jobs.heromotocorp.com")), /no job rows/);
  hero = "short";
  await assert.rejects(() => new SuccessFactorsAdapter().fetchJobs(src("Hero MotoCorp", "jobs.heromotocorp.com")), /stated 5 jobs/);
  for (const bad of ["https://jobs.atos.net", "jobs.atos.net/search", "", "localhost"]) {
    await assert.rejects(() => new SuccessFactorsAdapter().fetchJobs(src("X", bad)), `rejects ${bad}`);
  }
  // detail parsing: the element is a span with a nested div, so the close comes from span depth
  assert.ok((parseSfDetail(DETAIL_OK) || "").startsWith("<p>AAA"));
  assert.ok((parseSfDetail(DETAIL_OK) || "").includes("Nested requirements"));
  assert.strictEqual(parseSfDetail("<html><body>no body here</body></html>"), null);
  assert.strictEqual(parseSfDetail('<span class="jobdescription"><p>unbalanced'), null);

  // per-board cap
  detailCalls.length = 0;
  lastRequestByDomain.clear();
  const capped = new SuccessFactorsAdapter();
  capped.maxDetailFetchesPerBoard = 1;
  await capped.fetchJobs(src("Atos", "jobs.atos.net"));
  assert.strictEqual(detailCalls.length, 1, "the per-board cap bounds detail requests");

  // second template: li.job-tile
  const tr = parseSfTiles(TILES);
  assert.equal(tr.length, 2);
  assert.equal(tr[0].title, "Strategic Account Manager & Co");
  assert.equal(tr[0].location, "Virtual, North Carolina, United States");
  assert.equal(tr[0].date, "Dec 2, 2026");
  assert.equal(tr[0].department, "Sales");
  assert.equal(tr[1].date, "", "missing date stays empty");
  assert.equal(parseSfTotal(TILES), 3);
  assert.equal(parseSfRows(TILES).length, 0, "table parser ignores tiles");
  const tj = await new SuccessFactorsAdapter().fetchJobs(src("Tiles Co", "jobs.tiles.example"));
  assert.equal(tj.length, 3, "walks tile pages by rows returned and matches the stated total");
  assert.equal(tj[1].posted_at, null);
  assert.ok(tj[0].posted_at && tj[2].country_code === "FR");
  for (const yes of ["EWS Dummy Position-Testing", "Dummy position", "Test Position - Do not apply", "Job Testing"]) assert.ok(SF_DUMMY_TITLE.test(yes), yes);
  for (const no of ["Software Test Engineer", "Test Manager", "Quality Testing Lead", "Dummy Data Analyst", "Position Paper Writer", "Crash Test Technician"]) assert.ok(!SF_DUMMY_TITLE.test(no), no);
  globalThis.fetch = prev;
  console.log("successfactors adapter test: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
