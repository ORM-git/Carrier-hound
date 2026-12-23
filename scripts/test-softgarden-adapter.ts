/**
 * Offline test for the Softgarden adapter: row parsing, title cleanup, date, single-page read, unsolicited filter,
 * per-tenant robots (skip, missing, once per host). Fixtures are synthetic. Run: npx tsx scripts/test-softgarden-adapter.ts
 */
import assert from "assert";
import { SoftgardenAdapter, SOFTGARDEN_SLUG_RE, parseSoftgardenRows, parseSoftgardenDetail, softgardenCurrency, softgardenBoardCurrency, cleanSoftgardenTitle } from "./adapters/softgarden";
import { parseRobotsDisallows, robotsBlocks } from "./utils/tenant-robots";


// A real vacancy page, trimmed: the body is server-rendered into <div id="main">, and this one carries a
// commented-out paragraph first, which is exactly the trap the parser has to survive - a comment read as body text
// would pass a length check while saying nothing. Copied from schuelerhilfe.softgarden.io on 23 Dec 2026.
const DETAIL_PAGE = `<div id="main">
    <!--               <p class="margin-bottom-small">Die Schülerhilfe ist einer der führenden Anbieter von qualifizierten Bildungs- und Nachhilfeangeboten in Deutschland und Österreich sowie Deutschlands drittgrößtes Franchise-System. Seit über 45 Jahren bietet sie Einzelnachhilfe in kleinen Gruppen von drei bis fünf SchülerInnen. Die Schülerhilfe bietet Nachhilfe in Mathe, Deutsch, Englisch und vielen weiteren Fächern.</p>

                 <p class="margin-bottom-small">Wir suchen Abiturienten (m/w/d), Studenten (m/w/d), Lehrer (m/w/d), Akademiker (m/w/d) und Pensionäre (m/w/d), die unsere Schüler von der Grundschule bis zur Oberstufe erfolgreich in allen Fächern unterstützen können. </p>
  -->
                  <div class="free-text"><div class="sections sections--2"><section class="section section-border section-content section--1 first odd"><header class="section-content__header"><h2 class="section-content__title">Bürokraft / Quereinsteiger auf Mini Job Basis Hannover Nordsatdt(m/w/d) - Sprachschule iQ Lingua</h2></header><div class="section-content__body"><p><span style="font-size: 11pt;">iQ Lingua als Marke <strong>der Schülerhilfe</strong> für die Erwachsenenbildung besteht seit über 10 Jahren. Wir wollen weiter wachsen und suchen Sie als passende Ergänzung für unser Team.&nbsp;</span></p><p>Sie sind auf der Suche nach einem sinnvollen Minijob, bei dem Sie Ihr Organisationstalent einsetzen können? Dann sind Sie bei uns genau richtig!</p><p>Für die Besetzung unseres Standortes in Hannover Nordstadt&nbsp; suchen wir ab sofort <strong>Sie</strong> als Bürokraft (w/m/d) auf Minijob 5 Stunden von 14:00-19:00 nachmittags, unbefristet). Einarbeitung direkt vor Ort</p><p>&nbsp;</p><p><strong>Folgendes steht auf Ihrem Stundenplan</strong></p><ul><li>Sie leiten Ihren Standort und verantworten die Büro- und Unterrichtsorganisation</li><li>Sie führen Beratungsgespräche auch auf Englisch (C1), betreuen Ihre Kunden und sind Ansprechpartner für die Teilnehmer</li><li>In Ihrer neuen Position verbinden Sie einen attraktiven Minijob mit der Möglichkeit, etwas Sinnvolles zu tun und Menschen zu helfen.</li></ul><p><strong>Das bringen Sie mit</strong></p><ul><li>Berufserfahrung im Vertrieb und Büromanagement - Quereinsteiger (m/w/d) sind herzlich willkommen</li><li>Hohe Kundenorientierung – für Sie stehen die Bedürfnisse der Kunden immer im Mittelpunkt Ihrer Arbeit</li><li>Sicherer Umgang mit dem PC sowie Deutschkenntnisse auf C1 Niveau&nbsp;</li><li>Teamfähiges Organisationstalent mit Einfühlungsvermögen und Freude am Umgang mit Menschen</li></ul><p><strong>Hiervon profitieren Sie bei uns</strong></p><ul><li>Zuverlässiges Einkommen</li><li>Nette und hilfsbereite Kollegen aus der Zentrale und dem Außendienst, die Sie jederzeit in Ihrem Arbeitsalltag unterstützen</li><li>Verschiedene Mitarbeiterrabatte</li><li>Wertschätzende Unternehmenskultur, in der es auf jeden einzelnen Menschen ankommt</li><li>Sicheres Arbeitsumfeld bei einem deutschen Traditionsunternehmen, das seit 1974 erfolgreich im Nachhilfe-Markt ist und stetig weiter wächst</li><li>Eine sinnvolle Aufgabe, die nachhaltige Ergebnisse mit sich bringt und bei der Sie jungen Menschen aktiv helfen, die Schule zu meistern</li></ul></div></section><section class="section section-border section-content section--2 last even"><header class="section-content__header"><h2 class="section-content__title">Bürokraft / Quereinsteiger in Hannover Nordstadt - Sprachschule iQ Lingua</h2></header><div class="section-content__body"><p>Noch Fragen?</p><p><strong>Ihre Ansprechpartnerin:</strong></p><p>Petra Schiml</p><p>Tel.: 0172-5410441</p></div></section></div></div>
                  <div class="internal-text"></div>
              </div>



              <div id="footer">
       `;

// A body that came back and is real but short: the floor rejects it, and the contract says that is the floor's
// decision, not the source's silence - so it is counted in belowFloor and never reads as empty at the source.
const THIN_PAGE = `<div id="main"><div class="free-text"><p>Kurze Anzeige ohne Details.</p></div></div>`;
// A page that answers but carries no posting body at all: the shape a refusal is legitimate for, and only when the
// whole board was asked for.
const NOBODY_PAGE = `<html><body><p>Diese Anzeige ist nicht mehr verfügbar.</p></body></html>`;

const calls: string[] = [];
const realFetch = globalThis.fetch;
const row = (id: number, title: string, date: string, locs: string[]) => `<div class="matchElement" id="job_id_${id}">
  <div class="matchValue date">${date}</div><div target="_blank" class="matchValue title"><a href="../job/${id}/Slug-${id}?jobDbPVId=1&amp;l=de" target="_blank">${title}</a></div><div class="matchValue jobcategory">Produktion</div><div class="matchValue ProjectGeoLocationCity"><div><div class="location-container">${locs.map((l) => `<span class="location-view-item">${l}</span>`).join("")}</div></div></div></div>`;
const listing = (rows: string[]) => `<html><div id="x">${rows.join("")}</div><ul id="job-search-pagination" class="taloom-pager"></ul></html>`;
globalThis.fetch = (async (input: any) => {
  const u = String(input);
  calls.push(u);
  const host = new URL(u).hostname.split(".")[0];
  if (u.endsWith("/robots.txt")) {
    if (host === "blocked") return new Response("User-agent: *\nDisallow: /\n", { status: 200 });
    if (host === "norobots") return new Response("", { status: 404 });
    return new Response("User-agent: *\nDisallow: /api/\nDisallow: /apply/\nDisallow: /apply-choice*\nDisallow: /*/widgets/\n", { status: 200 });
  }
  if (host === "empty") return new Response(listing([]), { status: 200 });
  if (/\/job\/\d+/.test(u)) {
    if (host === "thin") return new Response(THIN_PAGE, { status: 200 });
    if (host === "nobody") return new Response(NOBODY_PAGE, { status: 200 });
    if (host === "mixed") return new Response(/\/job\/1/.test(u) ? DETAIL_PAGE : THIN_PAGE, { status: 200 });
    return new Response(DETAIL_PAGE, { status: 200 });
  }
  return new Response(listing([
    row(1, "Softwareentwickler (m/w/d) Backend", "26.11.26", ["Düsseldorf", "Köln", "Düsseldorf"]),
    row(2, "Initiativbewerbung", "01.01.26", ["Berlin"]),
    row(3, "Elektroniker &amp; Techniker (w/m/d)", "25.11.2026", ["Bruchsal"]),
    row(1, "Duplicate id", "26.11.26", ["X"]),
  ]), { status: 200 });
}) as any;

(async () => {
  assert.strictEqual(cleanSoftgardenTitle("Lehrling Elektronik (m/w/d)"), "Lehrling Elektronik");
  assert.strictEqual(cleanSoftgardenTitle("Teamleitung Quality (m/d/w) "), "Teamleitung Quality");
  assert.strictEqual(cleanSoftgardenTitle("Project Manager (f/m/x/d)"), "Project Manager");
  assert.strictEqual(cleanSoftgardenTitle("Engineer (Mechanical)"), "Engineer (Mechanical)");
  const rows = parseSoftgardenRows(listing([row(7, "A (m/w/d)", "26.11.26", ["Ulm"])]));
  assert.deepStrictEqual(rows[0], { id: "7", slug: "Slug-7", title: "A", date: "2026-11-26T00:00:00.000Z", location: "Ulm", category: "Produktion" });

  const ad = new SoftgardenAdapter();
  const ctx: any = {};
  const jobs = await ad.fetchJobs({ id: "sg-ok", name: "Ok GmbH", type: "softgarden" as any, target: "ok-gmbh", enabled: true }, ctx);
  assert.strictEqual(jobs.length, 2, "unsolicited application and duplicate id dropped");
  assert.strictEqual(jobs[0].title, "Softwareentwickler Backend");
  assert.strictEqual(jobs[0].location, "Düsseldorf, Köln");
  assert.strictEqual(jobs[0].apply_url, "https://ok-gmbh.softgarden.io/job/1/Slug-1");
  assert.strictEqual(jobs[0].source_job_id, "ok-gmbh-1");
  assert.strictEqual(jobs[0].posted_at as any, "2026-11-26T00:00:00.000Z");
  assert.strictEqual(jobs[1].posted_at as any, "2026-11-25T00:00:00.000Z");
  assert.strictEqual(jobs[1].title, "Elektroniker & Techniker");
  assert.strictEqual(ctx.report.pages.length, 1, "one GET per board");
  assert.strictEqual(calls.filter((c) => c === "https://ok-gmbh.softgarden.io/").length, 1, "one list GET per board");
  assert(calls.some((c) => /ok-gmbh\.softgarden\.io\/job\/\d+/.test(c)), "and a body GET for the postings that needed one");
  assert(!calls.some((c) => /\/(api|apply|rest)\b/.test(new URL(c).pathname)), "disallowed paths never requested");

  await assert.rejects(() => ad.fetchJobs({ id: "b", name: "B", type: "softgarden" as any, target: "blocked", enabled: true }), /robots/);
  assert(!calls.some((c) => c.includes("blocked.softgarden.io") && !c.endsWith("/robots.txt")), "a disallowed tenant is never fetched");
  assert.strictEqual((await ad.fetchJobs({ id: "n", name: "N", type: "softgarden" as any, target: "norobots", enabled: true })).length, 2, "no robots.txt means allowed");
  assert.deepStrictEqual(await ad.fetchJobs({ id: "e", name: "E", type: "softgarden" as any, target: "empty", enabled: true }), []);
  await ad.fetchJobs({ id: "ok2", name: "Ok GmbH", type: "softgarden" as any, target: "ok-gmbh", enabled: true });
  assert.strictEqual(calls.filter((c) => c === "https://ok-gmbh.softgarden.io/robots.txt").length, 1, "robots read once per host per process");
  await assert.rejects(() => ad.fetchJobs({ id: "x", name: "X", type: "softgarden" as any, target: "a/b", enabled: true }), /tenant/);
  assert(SOFTGARDEN_SLUG_RE.test("4wheels") && !SOFTGARDEN_SLUG_RE.test("A B"));

  const rules = parseRobotsDisallows("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /api/ # c\nDisallow: /apply-choice*\nDisallow: /*/widgets/\nDisallow: /x$");
  assert.deepStrictEqual(rules, ["/api/", "/apply-choice*", "/*/widgets/", "/x$"]);
  assert(robotsBlocks(rules, "/apply-choice-2") && robotsBlocks(rules, "/de/widgets/a") && robotsBlocks(rules, "/x") && !robotsBlocks(rules, "/xy") && !robotsBlocks(rules, "/de/vacancies"));

  // --- the body pass ---------------------------------------------------------------------------------------------
  // The defect this closes: every softgarden row was written with description '' by construction, so 1,993 rows in
  // four minutes on 22 Dec were unscorable. A row with a title and no body is worse than no row, because it counts as
  // growth and drags the one metric that measures quality.
  const body = parseSoftgardenDetail(DETAIL_PAGE);
  assert(body && body.length >= 60, `a real vacancy page yields a body (${body?.length ?? 0} chars)`);
  assert(!/45 Jahren/.test(body as string), "the commented-out paragraph is not body text");
  assert(/B[üu]rokraft|Sch[üu]lerhilfe|Nachhilfe/i.test(body as string), `the body is the posting's own text: ${(body as string).slice(0, 120)}`);
  assert.strictEqual(parseSoftgardenDetail("<html><body>nothing here</body></html>"), null, "a page with no body yields null, not an empty string");

  // Most softgarden pages have no <div id="main"> at all - two of the three boards sampled on 23 Dec - so the
  // free-text path is the common one, not the exception. Slicing at the attribute index left the tag's own text
  // (`class="free-text">`) at the head of the body; this pins the boundary.
  const freeTextOnly = parseSoftgardenDetail('<html><body><div class="free-text"><p>' + "x".repeat(120) + "</p></div></body></html>");
  assert(freeTextOnly !== null && freeTextOnly.startsWith("x"), `a free-text-only page starts at its body text: ${JSON.stringify((freeTextOnly || "").slice(0, 40))}`);

  // The other stored shape: 84 rows carry the fragment followed by a newline instead of a space, because those
  // tenants put a newline between the tag and the text (abatec, sampled live on 23 Dec). One function produces both,
  // so both are pinned - a cell that only ever sees a space-shaped page would pass while the newline shape leaked.
  const newlineShape = parseSoftgardenDetail('<html><body><div class="free-text">\n  <p>' + "y".repeat(120) + "</p></div></body></html>");
  assert(newlineShape !== null && newlineShape.startsWith("y"), `a newline-shaped page starts at its body text: ${JSON.stringify((newlineShape || "").slice(0, 40))}`);

  calls.length = 0;
  const withBody = await new SoftgardenAdapter().fetchJobs({ id: "ok3", name: "Ok GmbH", type: "softgarden" as any, target: "ok-gmbh", enabled: true }, {} as any);
  assert(withBody.length === 2, "the board still returns both postings");
  assert((withBody[0].description || "").length >= 60, `the posting carries its body (${(withBody[0].description || "").length} chars)`);
  assert.strictEqual(withBody[0].description, body, "and it is the parsed body, not a stub");
  assert.strictEqual(calls.filter((c) => /\/job\/\d+/.test(c)).length, 2, "one body GET per posting that needed one");

  // A stored body is reused, not refetched: the 24h reuse window is what keeps a 1,000-posting board affordable.
  calls.length = 0;
  const knownCtx: any = { knownJobs: new Map([["ok-gmbh-1", { description: "x".repeat(600), salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null }]]) };
  const reused = await new SoftgardenAdapter().fetchJobs({ id: "ok4", name: "Ok GmbH", type: "softgarden" as any, target: "ok-gmbh", enabled: true }, knownCtx);
  assert(!calls.some((c) => c.endsWith("/job/1/Slug-1")), "a posting whose body is already stored costs no detail GET");
  assert(calls.some((c) => c.endsWith("/job/3/Slug-3")), "a posting with no stored body is fetched");
  assert.strictEqual(reused.find((j) => j.source_job_id === "ok-gmbh-1")?.description, null, "a posting this run did not consult is returned with a null body, never an empty string");

  // The cap bounds a board: this is why the shard fills a few and the backfill drains the rest.
  calls.length = 0;
  const capped = new SoftgardenAdapter();
  capped.maxDetailFetchesPerBoard = 1;
  const capCtx: any = {};
  const cappedJobs = await capped.fetchJobs({ id: "ok5", name: "Ok GmbH", type: "softgarden" as any, target: "ok-gmbh", enabled: true }, capCtx);
  assert.strictEqual(calls.filter((c) => /\/job\/\d+/.test(c)).length, 1, "the per-board cap holds");
  // The cap is a fact about this run, so it is reported as not-fetched rather than left to read as "the source has
  // nothing". Both halves matter: the rows still come back (so they keep being heartbeated) and they carry null.
  assert.strictEqual(cappedJobs.length, 2, "every listed posting is still returned under the cap");
  assert.strictEqual(capCtx.report.unfetched?.count, 1, "the posting the cap skipped is reported as not fetched");
  assert.strictEqual(capCtx.report.unfetched?.reason, "cap", "and the reason is the cap, not the source");
  assert.strictEqual(cappedJobs.filter((j) => j.description === null).length, 1, "the unfetched posting carries a null body");
  assert.deepStrictEqual(capCtx.report.detailFetchedIds, ["ok-gmbh-1"], "only the body paid for this run is reported as fetched");

  // Currency: USD on a German board was wrong. The salary fields are null today, which is exactly how a wrong value
  // survives a year.
  assert.strictEqual(softgardenCurrency("DE"), "EUR");
  assert.strictEqual(softgardenCurrency(null), "EUR");
  assert.strictEqual(softgardenCurrency("CH"), "CHF");
  // The board decides, not the row: a Swiss tenant whose city does not resolve on its own is still CHF, and a mixed
  // board follows its majority rather than whichever posting happened to be read first.
  assert.strictEqual(softgardenBoardCurrency(["Zürich", "Winterthur"]), "CHF", "a Swiss board is CHF even where one city does not resolve");
  assert.strictEqual(softgardenBoardCurrency(["Berlin", "München"]), "EUR");
  assert.strictEqual(softgardenBoardCurrency(["Zürich", "Berlin"]), "EUR", "a mixed board follows its majority, and a tie stays EUR");
  assert.strictEqual(withBody[0].currency, "EUR", "a German board is priced in EUR");

  // A body that came back under the floor. The old behaviour wrote it as a description and the drain counted the
  // rest as "empty at the source"; the contract splits them: the body is not returned, and it lands in belowFloor.
  calls.length = 0;
  const mixedCtx: any = {};
  const mixedJobs = await new SoftgardenAdapter().fetchJobs({ id: "mixed1", name: "Mixed GmbH", type: "softgarden" as any, target: "mixed", enabled: true }, mixedCtx);
  assert.strictEqual(mixedJobs.length, 2, "every listed posting is still returned");
  assert.strictEqual(mixedJobs.find((j) => j.source_job_id === "mixed-3")?.description, null, "a below-floor body is not returned as a description");
  assert((mixedJobs.find((j) => j.source_job_id === "mixed-1")?.description || "").length > 400, "a body over the floor is returned");
  assert.strictEqual(mixedCtx.report.belowFloor, 1, "the below-floor body is counted as such");
  assert.strictEqual(mixedCtx.report.unfetched, undefined, "and it is not reported as not fetched");

  // Contract rule 4, both halves. A board that answered with no body at all CAN be refused - but only when every
  // posting on it was asked for, because the drain subtracts the board's whole missing count when a refusal lands.
  calls.length = 0;
  let refusal: any = null;
  try {
    await new SoftgardenAdapter().fetchJobs({ id: "nobody1", name: "Nobody GmbH", type: "softgarden" as any, target: "nobody", enabled: true }, {} as any);
  } catch (e) {
    refusal = e;
  }
  assert(refusal, "a whole board that answered with no body at all is refused");
  assert(/no body for any of 2 postings on nobody/.test(String(refusal.message)), `the refusal names the shape: ${refusal?.message}`);
  assert.strictEqual(refusal.noBodyAtSource, true, "and carries noBodyAtSource for the drain");
  assert.strictEqual(refusal.challenge, true, "and challenge, so ingest keeps the board in rotation without a failed board");

  // The same board under a cap must NOT refuse: one page out of two is a sample, and a refusal drawn from a sample
  // would report the board's whole backlog as nothing-at-source.
  calls.length = 0;
  const sampled = new SoftgardenAdapter();
  sampled.maxDetailFetchesPerBoard = 1;
  const sampledCtx: any = {};
  const sampledJobs = await sampled.fetchJobs({ id: "nobody2", name: "Nobody GmbH", type: "softgarden" as any, target: "nobody", enabled: true }, sampledCtx);
  assert.strictEqual(sampledJobs.length, 2, "a sampled board returns its postings instead of refusing");
  assert.strictEqual(sampledCtx.report.unfetched?.count, 1, "and says which one it did not fetch");
  assert.strictEqual(sampledCtx.report.unfetched?.reason, "cap", "with the cap as the reason");

  globalThis.fetch = realFetch;
  console.log("softgarden adapter test: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
