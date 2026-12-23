/**
 * scripts/backfill-scoring-inputs.ts
 *
 * Fill `jobs.scoring_inputs` for rows that do not have it yet, in batches, with a dry run first.
 *
 * What it writes: the two values a match score reads out of a posting - the skills it evidences and the years it
 * states - derived by the same functions the scorer uses, from the same text the scorer reads today (the row's own
 * title, description, skills and category). They travel as one jsonb value because shipping one without the other
 * moved the score on 3.4% to 17.4% of 900 sampled rows (16 Dec), always upward for a senior reader and downward for a
 * graduate.
 *
 * Why this cannot change a score: the derivation runs on exactly the fields the feed's scorer already reads off this
 * row, with exactly the functions it already calls, and the body it reads is job_descriptions.description_text - the
 * text the scorer is fed - never jobs.description, which is null on 95.8% of active rows and would derive an empty
 * value for nineteen rows in twenty.
 *
 * A row whose body is missing or under 60 characters is LEFT NULL, never written. A stored value wins over the row's
 * text by design, so an empty derivation written today would freeze that row at "no requirement stated" and keep
 * winning after its body arrived. Null means "not derived yet", which is what the reader falls back on today, so the
 * population that cannot be derived is counted in the dry run rather than stored.
 *
 * Usage:
 *   tsx scripts/backfill-scoring-inputs.ts --dry-run --limit 500
 *   tsx scripts/backfill-scoring-inputs.ts --minutes 15        # bounded run, resumable
 *   tsx scripts/backfill-scoring-inputs.ts --limit 5000 --batch 200
 *   tsx scripts/backfill-scoring-inputs.ts            # every row in the cohort
 *
 * Two independent bounds, because they answer different questions. --limit caps rows scanned; --minutes caps wall
 * clock. A row cap is a guess at throughput that goes stale the moment the database is busy; --minutes is the only
 * bound that holds when it is not.
 *
 * Env: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 */

import { createClient } from "@supabase/supabase-js";
import * as dotenv from "dotenv";
import { deriveScoringInputs, saysNothing, SCORING_INPUTS_VERSION } from "../src/lib/jobs/scoringInputs";

dotenv.config({ path: ".env.local" });
dotenv.config();

interface Row {
  id: string;
  title: string | null;
  skills: string[] | null;
  category: string | null;
  source?: string | null;
  source_job_id?: string | null;
  apply_url?: string | null;
}

function arg(name: string, fallback: string | null = null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return next && !next.startsWith("--") ? next : "true";
}

/** Measured throughput, printed so the next person sizes a bound from a number instead of a guess. */
function rowsPerMinute(rows: number, startedAt: number): number {
  const minutes = (Date.now() - startedAt) / 60_000;
  return minutes <= 0 ? rows : Math.round(rows / minutes);
}

/**
 * Control: re-derive a row that ALREADY carries a stored value and compare.
 *
 * The dry run says what the cohort's bodies derive to; it cannot say whether the derivation is the thing that is
 * empty or the text is. This does: take rows the ingest already derived (so their stored value is the ingest's own
 * answer), re-derive from the body this script reads, and count the matches. A match proves the function, the text
 * source and the call shape are all sound on this data, and moves the question to the cohort's text. A mismatch on
 * every row proves the opposite, and the backfill is the wrong instrument.
 */
async function control(supabase: ReturnType<typeof createClient>, n: number) {
  const { data, error } = await supabase
    .from("jobs")
    .select("id, title, skills, category, scoring_inputs")
    .eq("status", "active")
    .not("scoring_inputs", "is", null)
    .order("id", { ascending: true })
    .limit(n);
  if (error) {
    console.error("Control read failed:", error.message);
    process.exit(1);
  }
  const rows = (data || []) as (Row & { scoring_inputs: any })[];
  const bodyById = new Map<string, string>();
  const { data: bodyRows, error: bodyError } = await supabase
    .from("job_descriptions")
    .select("job_id, description_text")
    .in("job_id", rows.map((r) => r.id));
  if (bodyError) {
    console.error("Control body read failed:", bodyError.message);
    process.exit(1);
  }
  for (const b of (bodyRows || []) as { job_id: string; description_text: string | null }[]) {
    bodyById.set(b.job_id, b.description_text ?? "");
  }
  let matched = 0;
  let sameFrom = 0;
  for (const row of rows) {
    const stored = row.scoring_inputs || {};
    const text = (bodyById.get(row.id) || "").trim();
    const derived = deriveScoringInputs({
      title: row.title ?? "",
      description: text,
      skills: row.skills ?? [],
      category: row.category ?? "",
    });
    const ok =
      JSON.stringify([...(stored.skills || [])].sort()) === JSON.stringify([...derived.skills].sort()) &&
      (stored.requiredYearsMin ?? null) === derived.requiredYearsMin;
    if (ok) matched += 1;
    if (typeof stored.from === "number" && stored.from === derived.from) sameFrom += 1;
    console.log(
      `${ok ? "MATCH   " : "MISMATCH"} ${row.id} body ${text.length} chars | stored skills ${(stored.skills || []).length} years ${stored.requiredYearsMin ?? "null"} from ${typeof stored.from === "number" ? stored.from : "absent"} | re-derived skills ${derived.skills.length} years ${derived.requiredYearsMin ?? "null"} from ${derived.from}`
    );
  }
  console.log(
    `\ncontrol: ${matched} of ${rows.length} stored values re-derived identically; ${sameFrom} of ${rows.length} carry the same \`from\` body length`
  );
}

async function main() {
  const dryRun = arg("dry-run") === "true";
  // No cap unless one is asked for. The old default of 100,000 was a silent ceiling: an unbounded run stopped there
  // and printed a total that read as "the cohort is done" when 250k rows were still behind it.
  const limitArg = arg("limit", null);
  const limit = limitArg === null ? Number.POSITIVE_INFINITY : Number(limitArg);
  // The wall-clock bound. Ingest owns the database for ~100 minutes of every 120 (cron 17 0-23/2, 120-minute job
  // timeout), so this script's only window is the ~20 minutes after an ingest finishes. A run that hits this bound
  // stops cleanly between pages and the next dispatch resumes from the same id.
  const minutesArg = arg("minutes", null);
  const minutes = minutesArg === null ? Number.POSITIVE_INFINITY : Number(minutesArg);
  const batch = Math.max(1, Math.min(500, Number(arg("batch", "200"))));
  const startedAt = Date.now();
  let stoppedByDeadline = false;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");
    process.exit(1);
  }
  const supabase = createClient(url, key, { auth: { persistSession: false } });

  const controlArg = arg("control", null);
  if (controlArg !== null) {
    await control(supabase, Number(controlArg) || 20);
    return;
  }

  // Parallel row updates: PostgREST has no bulk update with per-row values, so this is one request per row.
  const UPDATE_CONCURRENCY = 8;

  let written = 0;
  let scanned = 0;
  const buckets = {
    noDescription: 0,
    shortDescription: 0,
    fullDescription: 0,
    withYears: 0,
    withSkills: 0,
    withBoth: 0,
    leftNull: 0,
    saidNothing: 0,
    // Body length, in bands, for every row scanned. A derivation that says nothing is a fact about the text, and the
    // length is the cheapest thing that separates "the posting states nothing" from "we stored a snippet".
    lengthHist: { under60: 0, s60to199: 0, s200to599: 0, s600to1499: 0, s1500plus: 0 } as Record<string, number>,
    markupBodies: 0,
    // Per source, because "the cohort says nothing" is not actionable and "these four sources say nothing" is: the
    // fetch that produces their bodies is one owner's problem, not a property of the column.
    bySource: {} as Record<string, { scanned: number; substantive: number; saidNothing: number; writable: number }>,
  };
  const tally = (src: string) =>
    (buckets.bySource[src] ||= { scanned: 0, substantive: 0, saidNothing: 0, writable: 0 });
  // How many uninformative bodies to show the opening of, so a human can see what kind of text this is.
  const sampleArg = arg("sample", null);
  let sampleLeft = sampleArg === null ? 0 : Number(sampleArg) || 0;
  // Evidence lines: one machine-readable row per line, for handing a cohort row to whoever owns the fetch. The
  // scraper lane has no database access and cannot find these rows through the feed, so the row has to travel.
  const evidenceArg = arg("evidence", null);
  let evidenceLeft = evidenceArg === null ? 0 : Number(evidenceArg) || 0;
  // Fields: id, source, source_job_id, apply_url, body length, markup present, opening 120 chars, closing 120 chars.
  // The tail is there because an opening can be clean prose while the body continues into page chrome, and that is a
  // different defect from a body that is clean end to end.
  const MARKUP = /<(div|p|span|img|br|ul|li|h[1-6])\b/i;
  const evidence = (r: Row, text: string) =>
    console.log(
      [
        "EVIDENCE",
        r.id,
        r.source || "(none)",
        r.source_job_id || "(none)",
        r.apply_url || "(none)",
        String(text.length),
        MARKUP.test(text) ? "markup" : "prose",
        text.slice(0, 120).replace(/\s+/g, " "),
        text.slice(-120).replace(/\s+/g, " "),
      ].join("\t")
    );
  // A single named row, printed before the scan and whether or not it is in the cohort.
  const rowArg = arg("row", null);
  const band = (len: number): string =>
    len < 60 ? "under60" : len < 200 ? "s60to199" : len < 600 ? "s200to599" : len < 1500 ? "s600to1499" : "s1500plus";
  let lastId = "";

  if (rowArg) {
    const { data: one, error: oneError } = await supabase
      .from("jobs")
      .select("id, title, skills, category, source, source_job_id, apply_url, scoring_inputs")
      .eq("id", rowArg)
      .limit(1);
    if (oneError) {
      console.error("Named row read failed:", oneError.message);
      process.exit(1);
    }
    const r = (one || [])[0] as Row | undefined;
    if (!r) console.error(`Named row ${rowArg} not found.`);
    else {
      const { data: b } = await supabase.from("job_descriptions").select("description_text").eq("job_id", r.id).limit(1);
      const text = ((b || [])[0] as { description_text: string | null } | undefined)?.description_text ?? "";
      console.log(`named row, stored value present: ${(r as any).scoring_inputs ? "yes" : "no"}`);
      evidence(r, text.trim());
    }
  }

  const rereadArg = arg("reread", null);
  if (rereadArg !== null) {
    const want = Number(rereadArg) || 10;
    // Cohort rows the ingest has demonstrably touched since 22 Dec and which still hold an uninformative body. If the
    // guard makes junk permanent, these are the rows that prove it: re-read after the extraction changed, still junk.
    const { data: touched, error: touchedError } = await supabase
      .from("jobs")
      .select("id, title, skills, category, source, source_job_id, apply_url")
      .eq("status", "active")
      .is("scoring_inputs", null)
      // jobs has no updated_at column (the 400 that failed the band step). last_seen_at is the right field anyway: it
      // moves when the ingest sees the posting again, which is exactly "the ingest re-read this row".
      .is("description", null)
      .gte("last_seen_at", "2026-12-22T00:00:00Z")
      .order("last_seen_at", { ascending: false })
      .limit(400);
    if (touchedError) {
      console.error("Re-read query failed:", touchedError.message);
      process.exit(1);
    }
    const candidates = (touched || []) as Row[];
    let shown = 0;
    for (let i = 0; i < candidates.length && shown < want; i += 100) {
      const slice = candidates.slice(i, i + 100);
      const { data: bodies, error: bodyErr } = await supabase
        .from("job_descriptions")
        .select("job_id, description_text")
        .in("job_id", slice.map((r) => r.id));
      if (bodyErr) {
        console.error("Re-read body query failed:", bodyErr.message);
        process.exit(1);
      }
      const byId = new Map<string, string>();
      for (const b of (bodies || []) as { job_id: string; description_text: string | null }[]) byId.set(b.job_id, b.description_text ?? "");
      for (const r of slice) {
        if (shown >= want) break;
        const text = (byId.get(r.id) || "").trim();
        if (text.length < 60) continue;
        const inputs = deriveScoringInputs({ title: r.title ?? "", description: text, skills: r.skills ?? [], category: r.category ?? "" });
        if (!saysNothing(inputs)) continue;
        shown += 1;
        evidence(r, text);
      }
    }
    console.log(`\nreread: ${shown} cohort row(s) last seen since 2026-12-22 that still hold an uninformative body (of ${candidates.length} candidates)`);
    return;
  }

  while (scanned < limit) {
    // Checked between pages, so the overrun is one page of reads and at most one page of updates (~8 concurrent
    // PostgREST requests), never a whole pass.
    if (Date.now() - startedAt > minutes * 60_000) {
      stoppedByDeadline = true;
      break;
    }
    const pageSize = Math.min(batch, limit - scanned);
    let query = supabase
      .from("jobs")
      .select("id, title, skills, category, source, source_job_id, apply_url")
      .is("scoring_inputs", null)
      .eq("status", "active")
      // The cohort, not the population. A row that carries its own body in jobs.description already scores from real
      // text without a stored value, so filling it is work nobody is waiting for - and the run has a 20-minute window
      // in which to do the work that matters. Measured 23 Dec on the 5,000 newest active rows: 74.66% keep the body
      // only in job_descriptions, 18.20% only in jobs.description, 0.86% in both. This filter drops the 18.20%.
      //
      // Whitespace-only descriptions pass this filter (PostgREST cannot btrim) and are then filled like any other
      // row. That is the harmless direction: the value is derived from the real body, not from the whitespace.
      .or("description.is.null,description.eq.")
      .order("id", { ascending: true })
      .limit(pageSize);
    // The first page has no lower bound: id > '' is not a uuid and Postgres rejects it.
    if (lastId) query = query.gt("id", lastId);
    const { data, error } = await query;
    if (error) {
      console.error("Read failed:", error.message);
      process.exit(1);
    }
    const rows = (data || []) as Row[];
    if (rows.length === 0) break;
    scanned += rows.length;
    lastId = rows[rows.length - 1].id;

    // Bodies live in job_descriptions, never in jobs.description. Read in chunks of 100 ids: the id list travels in
    // the query string, and 500 uuids overflow it (the request fails before Postgres sees it).
    const bodyById = new Map<string, string>();
    for (let i = 0; i < rows.length; i += 100) {
      const ids = rows.slice(i, i + 100).map((r) => r.id);
      const { data: bodyRows, error: bodyError } = await supabase
        .from("job_descriptions")
        .select("job_id, description_text")
        .in("job_id", ids);
      if (bodyError) {
        console.error("Body read failed:", bodyError.message);
        process.exit(1);
      }
      for (const b of (bodyRows || []) as { job_id: string; description_text: string | null }[]) {
        bodyById.set(b.job_id, b.description_text ?? "");
      }
    }

    const payload: { id: string; scoring_inputs: ReturnType<typeof deriveScoringInputs> }[] = [];
    for (const row of rows) {
      const text = (bodyById.get(row.id) || "").trim();
      const src = row.source || "(none)";
      tally(src).scanned += 1;
      if (text.length >= 60) {
        tally(src).substantive += 1;
        if (/<(div|p|span|img|br|ul|li|h[1-6])\b/i.test(text)) buckets.markupBodies += 1;
      }
      buckets.lengthHist[band(text.length)] += 1;
      if (text.length === 0) buckets.noDescription += 1;
      else if (text.length < 60) buckets.shortDescription += 1;
      else buckets.fullDescription += 1;
      if (text.length < 60) {
        // Not derivable: leave the column null so the reader keeps falling back to the row's own text.
        buckets.leftNull += 1;
        continue;
      }
      const inputs = deriveScoringInputs({
        title: row.title ?? "",
        description: text,
        skills: row.skills ?? [],
        category: row.category ?? "",
      });
      if (inputs.requiredYearsMin !== null) buckets.withYears += 1;
      if (inputs.skills.length > 0) buckets.withSkills += 1;
      if (inputs.skills.length > 0 && inputs.requiredYearsMin !== null) buckets.withBoth += 1;
      // A derivation that states nothing is a claim, and a stored value wins over the row's text - writing it here
      // would freeze the row against the body that arrives later. Same rule the ingest gate applies.
      if (saysNothing(inputs)) {
        buckets.saidNothing += 1;
        tally(src).saidNothing += 1;
        if (evidenceLeft > 0) {
          evidenceLeft -= 1;
          evidence(row, text);
        }
        if (sampleLeft > 0) {
          sampleLeft -= 1;
          // The opening of the body only. This is data for whoever owns the fetch: it says what kind of text it is
          // without anyone having to open the row.
          console.log(`\nsample ${row.id} source=${src} len=${text.length}: ${text.slice(0, 120).replace(/\s+/g, " ")}`);
        }
        continue;
      }
      tally(src).writable += 1;
      payload.push({ id: row.id, scoring_inputs: inputs });
    }
    if (payload.length === 0) continue;

    if (dryRun) {
      written += payload.length;
      continue;
    }

    // A keyed UPDATE per row, not an upsert. PostgREST's upsert is INSERT ... ON CONFLICT DO UPDATE, and Postgres
    // validates the proposed tuple's NOT NULL columns before resolving the conflict: jobs.company is NOT NULL, so
    // every upsert of {id, scoring_inputs} failed with "null value in column company of relation jobs". An update
    // touches only the column it names.
    for (let i = 0; i < payload.length; i += UPDATE_CONCURRENCY) {
      const slice = payload.slice(i, i + UPDATE_CONCURRENCY);
      const results = await Promise.all(
        slice.map((row) => supabase.from("jobs").update({ scoring_inputs: row.scoring_inputs }).eq("id", row.id))
      );
      const failed = results.find((r) => r.error);
      if (failed?.error) {
        console.error(`Write failed at ${written} rows:`, failed.error.message);
        process.exit(1);
      }
    }
    written += payload.length;
    process.stdout.write(`\r${dryRun ? "would write" : "wrote"} ${written} rows (scanned ${scanned})`);
  }

  console.log(
    `\n${dryRun ? "DRY RUN - nothing written. " : ""}version ${SCORING_INPUTS_VERSION}` +
      `\nrows ${written}` +
      `\n  no description:      ${buckets.noDescription}` +
      `\n  short description:   ${buckets.shortDescription}` +
      `\n  substantive text:    ${buckets.fullDescription}` +
      `\n  stated years found:  ${buckets.withYears}` +
      `\n  left null (body states no requirement): ${buckets.saidNothing}` +
      `\n  left null (body missing or under 60 chars): ${buckets.leftNull}` +
      `\n  derivable: skills ${buckets.withSkills}, years ${buckets.withYears}, both ${buckets.withBoth}` +
      `\n  bodies carrying html markup: ${buckets.markupBodies}` +
      `\n  body length: under 60 ${buckets.lengthHist.under60}, 60-199 ${buckets.lengthHist.s60to199},` +
      ` 200-599 ${buckets.lengthHist.s200to599}, 600-1499 ${buckets.lengthHist.s600to1499},` +
      ` 1500+ ${buckets.lengthHist.s1500plus}` +
      (stoppedByDeadline
        ? `\nstopped at the ${minutes}-minute bound after scanning ${scanned} rows; the next dispatch resumes from here.`
        : "") +
      `\nelapsed ${Math.round((Date.now() - startedAt) / 1000)}s at ${rowsPerMinute(scanned, startedAt)} rows/min scanned` +
      (dryRun ? "" : `, ${rowsPerMinute(written, startedAt)} rows/min written`)
  );
  const top = Object.entries(buckets.bySource)
    .sort((a, b) => b[1].scanned - a[1].scanned)
    .slice(0, 15);
  console.log("\nby source: scanned / substantive / says nothing / writable");
  for (const [src, v] of top) {
    console.log(`  ${src}: ${v.scanned} / ${v.substantive} / ${v.saidNothing} / ${v.writable}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
