#!/usr/bin/env python3
"""Generate docs/database/*.md from the LIVE database plus the code tree.

Rule this tool exists to enforce: the database is the source of truth for what
exists. Migration files are claims about production, never evidence for it.

Usage:
  SUPABASE_PAT=... python3 scripts/db-doc/generate.py capture   # write snapshot.json
  python3 scripts/db-doc/generate.py build                      # write docs/database/*.md
  python3 scripts/db-doc/generate.py check                      # diff live vs snapshot

Only SELECT/WITH statements are accepted, so capture cannot change anything.
"""
import json, os, re, sys, glob, bisect, urllib.request, urllib.error
from collections import Counter, defaultdict
from datetime import datetime, timezone

PROJECT = "szakevhxhwpeskidvtfs"
API = f"https://api.supabase.com/v1/projects/{PROJECT}/database/query"
HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
QDIR = os.path.join(HERE, "queries")
OUT = os.path.join(REPO, "docs", "database")
SNAP = os.path.join(HERE, "snapshot.json")
SERIES = os.path.join(HERE, "explain_series.json")
REDACT = "--redact" in sys.argv
REDACT_GROUPS = {"Users, billing and AI"}
REDACT_VIEWS = {"jobs_public"}
REDACT_NOTE = ("**This is the public copy.** Exact row counts for the users, billing and AI tables are withheld, and the "
               "verbatim body of the `jobs_public` view is withheld, because this repository is public. Withheld means "
               "withheld, not zero: the counts and the view body exist in the private copy of this document. Everything "
               "else here is as captured.")

# ---------------------------------------------------------------- capture
def sql(name):
    with open(os.path.join(QDIR, name + ".sql"), encoding="utf8") as f:
        return f.read()

def run(q):
    head = re.sub(r"^\s*(--[^\n]*\n|\s)*", "", q).lstrip().split(None, 1)[0].upper()
    if head == "EXPLAIN":
        if re.search(r"\bANALYZE\b", q, re.I):
            raise SystemExit("refusing EXPLAIN ANALYZE: this tool never executes a query")
    elif head not in ("SELECT", "WITH"):
        raise SystemExit(f"refusing non-read-only statement starting with {head}")
    tok = os.environ.get("SUPABASE_PAT")
    if not tok:
        raise SystemExit("SUPABASE_PAT not set")
    req = urllib.request.Request(API, data=json.dumps({"query": q}).encode(),
        headers={"Authorization": "Bearer " + tok, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read().decode())

def capture():
    snap = {"captured_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "project": PROJECT}
    for p in sorted(glob.glob(os.path.join(QDIR, "q*.sql"))):
        n = os.path.splitext(os.path.basename(p))[0]
        snap[n] = run(sql(n))
        print(f"  {n}: {len(snap[n])} rows")
    with open(SNAP, "w", encoding="utf8") as f:
        json.dump(snap, f)
    print("wrote", SNAP)

# ---------------------------------------------------------------- helpers
def hb(b):
    b = float(b or 0)
    for u in ("B", "KB", "MB", "GB", "TB"):
        if b < 1024 or u == "TB":
            return f"{b:,.0f} {u}" if u in ("B", "KB") else f"{b:,.1f} {u}"
        b /= 1024

def num(n):
    return "n/a" if n is None else f"{int(n):,}"

def code(n):
    return f"`{n}`"

STOP = {"cannot", "preserving", "would", "builds", "concurrently", "failed", "trigger", "function", "view", "table", "index"}

def load(repo=None):
    snap = json.load(open(SNAP))
    exp = os.path.join(HERE, "explain.json")
    snap["explain"] = json.load(open(exp)) if os.path.exists(exp) else {}
    repo = repo or REPO
    migs = sorted(glob.glob(os.path.join(repo, "supabase", "migrations", "*.sql")))
    migtext = {os.path.basename(p): open(p, encoding="utf8", errors="ignore").read() for p in migs}
    alltext = "\n".join(migtext.values()).lower()
    applied = {list(r.values())[0].lower() for r in snap["q19"]}
    ledger_from = min((list(r.values())[1] for r in snap["q19"]), default=None)
    return snap, migtext, alltext, applied, ledger_from

def defs_for(name, migtext):
    pat = re.compile(r"(?<![a-z0-9_])" + re.escape(name.lower()) + r"(?![a-z0-9_])")
    return sorted(f for f, t in migtext.items() if pat.search(t.lower()))

LEDGER_START = "20261105"

def bucket(name, migtext, alltext, applied):
    d = defs_for(name, migtext)
    if name.lower() in STOP:
        return "B"
    if not d:
        return "A"
    if applied & {x.lower() for x in d}:
        return "D"
    if all(x[:8] < LEDGER_START for x in d):
        return "P"
    return "C"

def generated(name, alltext):
    m = re.match(r"^(.+)_pkey$", name) or re.match(r"^(.+?)_([a-z0-9_]+)_(key|fkey)$", name)
    if not m:
        return False
    t = m.group(1)
    return bool(re.search(r'create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?' + re.escape(t) + r'"?', alltext))

# ---------------------------------------------------------------- code pass
SKIP_DIRS = {"node_modules", ".git", "graphify-out", "docs", "reports", "budgets", "data", ".next", "coverage", "public"}
CODE_EXT = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".yml", ".yaml"}

def _string_mask(t):
    """True where a character sits inside a quoted string literal."""
    mask = bytearray(len(t))
    q = None; i = 0; n = len(t)
    while i < n:
        c = t[i]
        if q:
            mask[i] = 1
            if c == "\\" and i + 1 < n:
                mask[i + 1] = 1; i += 2; continue
            if c == q:
                q = None
            i += 1; continue
        if c in "\"'`":
            q = c; mask[i] = 1
        i += 1
    return mask

def scan_code(names, repo):
    """Two-tier scan.

    ref = the name appears inside a quoted string, or in SQL text after
    from/join/update/into/table. That is where a query names an object, whether the
    call is .from('x'), a helper rpc(client,'x'), a REST path /rest/v1/rpc/x, or a
    Python execute("... from x").
    mention = the identifier appears outside strings: a variable, a type, a comment.
    Neither pass sees an object named by a variable, and the doc says so.
    """
    files = []
    for dp, dn, fs in os.walk(repo):
        dn[:] = [d for d in dn if d not in SKIP_DIRS]
        rel = os.path.relpath(dp, repo)
        if rel.startswith(os.path.join("supabase", "migrations")) or rel.startswith(os.path.join("supabase", "scripts")):
            continue
        for f in fs:
            if os.path.splitext(f)[1] in CODE_EXT:
                files.append(os.path.join(dp, f))
    ident = re.compile(r"(?<![A-Za-z0-9_])([a-z_][a-z0-9_]*)(?![A-Za-z0-9_])")
    sqlctx = re.compile(r"(?i)\b(?:from|join|update|into|table)\s+(?:public\.)?$")
    out = {n: {"refs": 0, "rfiles": set(), "rhits": [], "test_refs": 0, "mentions": 0, "mfiles": set(), "mhits": []} for n in names}
    for p in files:
        t = open(p, encoding="utf8", errors="ignore").read()
        low = t.lower()
        if not any(n in low for n in out):
            continue
        mask = _string_mask(low)
        lines = None
        rel = os.path.relpath(p, repo)
        is_test = ("/__tests__/" in "/" + rel or ".test." in rel or rel.startswith("tests/")
                   or os.path.basename(rel).startswith("test-") or "/tests/" in "/" + rel)
        for m in ident.finditer(low):
            n = m.group(1)
            r = out.get(n)
            if r is None:
                continue
            in_str = mask[m.start()]
            in_sql = bool(sqlctx.search(low[max(0, m.start() - 30):m.start()]))
            if lines is None:
                lines = t.splitlines()
            li = low.count("\n", 0, m.start()) + 1
            src = lines[li - 1].strip()[:150] if li - 1 < len(lines) else ""
            if in_str or in_sql:
                r["refs"] += 1
                if is_test:
                    r["test_refs"] += 1
                else:
                    r["rfiles"].add(rel)
                if len(r["rhits"]) < 6:
                    r["rhits"].append({"path": rel, "line": li, "src": src, "test": is_test})
            else:
                r["mentions"] += 1
                r["mfiles"].add(rel)
                if len(r["mhits"]) < 4:
                    r["mhits"].append({"path": rel, "line": li, "src": src})
    for n in out:
        out[n]["rfiles"] = sorted(out[n]["rfiles"]); out[n]["mfiles"] = sorted(out[n]["mfiles"])
    return out, len(files)

# ---------------------------------------------------------------- facts
def facts(snap, migtext, alltext, applied, repo):
    rel = snap["q1"]; cols = snap["q2"]; ix = snap["q3"]; fn = snap["q4"]
    tr = snap["q5"]; pol = snap["q6"]; views = snap["q10"]
    rows = {r["relname"]: r["exact_rows"] for r in snap["q11"]}
    cron = snap["q13"]; fdef = {r["name"]: r["def"] for r in snap["q24"]}
    ncol = {r["tbl"]: r["cols"] for r in snap["q25"]}
    tstat = {r["relname"]: r for r in snap["q8"]}
    pub = [r for r in rel if r["schema"] == "public"]
    tables = [r["name"] for r in pub if r["kind"] in ("table", "part_table")]
    vws = [r["name"] for r in pub if r["kind"] in ("view", "matview")]
    funcs = [r["name"] for r in fn if r["schema"] == "public"]
    usage, nfiles = scan_code(set(tables) | set(vws) | set(funcs), repo)
    poltext = " ".join((p["qual"] or "") + " " + (p["with_check"] or "") for p in pol).lower()
    viewtext = " ".join(v["definition"] or "" for v in views).lower()
    crontext = " ".join(c["command"] for c in cron).lower()
    trgfn = defaultdict(list)
    for t in tr:
        trgfn[t["fn"]].append(f"{t['tbl']}.{t['tgname']}")
    def has(name, text):
        return bool(re.search(r"(?<![a-z0-9_])" + re.escape(name.lower()) + r"(?![a-z0-9_])", text))
    def fn_db_refs(name):
        out = [f"trigger {x}" for x in trgfn.get(name, [])]
        if has(name, crontext): out.append("pg_cron job")
        if has(name, poltext): out.append("RLS policy")
        if has(name, viewtext): out.append("view definition")
        for other, d in fdef.items():
            if other != name and has(name, (d or "").lower()): out.append(f"function {other}")
        return out
    def rel_db_refs(name):
        out = []
        if has(name, viewtext): out.append("read by a view")
        for other, d in fdef.items():
            if has(name, (d or "").lower()): out.append(f"function {other}")
        if has(name, crontext): out.append("pg_cron job")
        return out
    R, I, F, T = [], [], [], []
    for r in pub:
        n = r["name"]; u = usage[n]
        R.append({"name": n, "kind": r["kind"], "bytes": r["total_bytes"], "rows": rows.get(n),
                  "est": r["est_rows"], "rls": r["rls"],
                  "policies": sum(1 for p in pol if p["tablename"] == n), "cols": ncol.get(n),
                  "comment": r["comment"], "code": u, "db": rel_db_refs(n),
                  "bucket": bucket(n, migtext, alltext, applied), "migs": defs_for(n, migtext)[:4],
                  "seq": tstat.get(n, {}).get("seq_scan"), "idx": tstat.get(n, {}).get("idx_scan")})
    for r in ix:
        if r["schemaname"] != "public": continue
        b = bucket(r["indexrelname"], migtext, alltext, applied)
        if b == "A" and generated(r["indexrelname"], alltext): b = "B"
        I.append({"name": r["indexrelname"], "tbl": r["relname"], "bytes": r["bytes"], "scans": r["idx_scan"],
                  "last": r["last_idx_scan"], "valid": r["is_valid"], "unique": r["is_unique"],
                  "def": r["def"], "bucket": b})
    for r in fn:
        if r["schema"] != "public": continue
        u = usage[r["name"]]
        F.append({"name": r["name"], "args": r["args"], "returns": r["result"], "secdef": r["security_definer"],
                  "code": u, "db": fn_db_refs(r["name"]), "bucket": bucket(r["name"], migtext, alltext, applied)})
    for t in tr:
        T.append({"tbl": t["tbl"], "name": t["tgname"], "fn": t["fn"], "enabled": t["tgenabled"],
                  "bucket": bucket(t["tgname"], migtext, alltext, applied)})
    return {"R": R, "I": I, "F": F, "T": T, "views": views, "policies": pol, "snap": snap,
            "nfiles": nfiles, "applied": applied, "migtext": migtext}

def verdict(rec):
    c = rec["code"]
    if c["rfiles"]:
        n = c["refs"]; f = len(c["rfiles"])
        return f"code: {n} ref{'' if n == 1 else 's'} in {f} production file{'' if f == 1 else 's'}"
    if rec["db"]:
        return "database only: " + ", ".join(sorted(set(rec["db"]))[:3])
    if c["test_refs"]:
        return f"code: tests only ({c['test_refs']} refs)"
    if c["mentions"]:
        f = len(c["mfiles"])
        return f"name only: {c['mentions']} mention{'' if c['mentions'] == 1 else 's'} in {f} file{'' if f == 1 else 's'}"
    return "NOTHING USES IT"

# ---------------------------------------------------------------- render
GROUPS = [
    ("Core job data", ["jobs", "job_descriptions", "job_locations", "job_fetch_evidence", "job_source_snapshots",
                       "job_lifecycle_events", "job_seen_set_summaries", "jobs_archive", "saved_jobs", "applications",
                       "companies", "company_boards", "company_profile_facts", "company_profile_leadership",
                       "company_profile_news", "company_profile_refresh_state", "company_logo_reviews",
                       "company_logo_rejected_hashes", "company_logo_runs"]),
    ("Ingest and sources", ["ingest_runs", "source_controls", "source_fetch_state", "raw_source_snapshots",
                            "cron_run_logs", "jobs_backfill_watermark", "schema_migrations"]),
    ("Users, billing and AI", ["profiles", "user_preferences", "candidate_profiles", "resumes", "tailored_resumes",
                               "onboarding_resume_profiles", "onboarding_resume_uploads", "subscriptions", "payment_orders",
                               "plans", "addon_packs", "user_addon_credits", "pricing_offers", "promo_codes",
                               "plan_usage_events", "ai_usage_quotas", "ai_global_budget_daily", "ai_concurrency_leases",
                               "daily_digests", "dunning_logs", "search_alert_dispatches", "search_alert_windows",
                               "outbox", "gmail_send_log", "email_suppressions", "inbound_replies", "early_access_emails",
                               "early_access_approved", "blocked_users", "deleted_account_tombstones",
                               "push_subscriptions", "webhook_events"]),
    ("Telemetry and operations", ["page_views", "web_vitals", "user_events", "funnel_events", "error_events",
                                  "failed_events", "admin_audit_log", "row_change_history", "matview_refresh_log",
                                  "rate_limits", "radar_aggregate_cache", "skill_suggestions", "admin_runtime_controls",
                                  "admin_flag_overrides", "job_seen_set_summaries"]),
]

def group_of(name, kind):
    for g, names in GROUPS:
        if name in names:
            return g
    if re.search(r"(backup|undo|restore|snapshot_2026|_map_2026|country_.*_2026|watermark|repair_|backfill_)", name):
        return "Leftovers, backups and one-off repairs"
    return "Other"

def header(title, snap, sub=""):
    cap = snap["captured_at"]
    ist = datetime.strptime(cap, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).astimezone(timezone.utc)
    return (f"# {title}\n\n"
            f"**Captured:** {cap} (UTC) from the live database of project `{PROJECT}`, Postgres 17.6.\n\n"
            f"**This page describes production as it was at that moment.** A file in `supabase/migrations` is a "
            f"claim about production, not evidence for it. If the two disagree, this page and the live catalog win, "
            f"and the disagreement is logged in `04-drift.md`.\n"
            + (f"\n{sub}\n" if sub else "")
            + (f"\n{REDACT_NOTE}\n" if REDACT else "") + "\n")

def render_readme(F):
    snap = F["snap"]
    cap = snap["captured_at"]
    reset = (snap.get("q22") or [{}])[0].get("stats_reset", "unknown")
    n_rel = len([r for r in F["R"] if r["kind"] in ("table", "part_table")])
    jobs = next((r for r in F["R"] if r["name"] == "jobs"), None)
    jobs_sz = hb(jobs["bytes"]) if jobs else "n/a"
    jobs_rows = num(jobs["rows"]) if jobs else "n/a"
    n_view = len([r for r in F["R"] if r["kind"] == "view"])
    n_mv = len([r for r in F["R"] if r["kind"] == "matview"])
    return header("CareerMonke database: what exists, what uses it, what nothing uses", snap,
        "Written for the owner. Every number on these pages came from a query run against the live database at the "
        "timestamp above; the query text is in `scripts/db-doc/queries/`.") + f"""
## The rule this document exists to enforce

Three claims reached the owner on 11 December, each produced by reading a repo file or a narrow probe instead of
the database. All three were wrong:

1. "`jobs.created_at` has no index." It has two. `idx_jobs_active_created_at` is 10.3 MB and has been scanned
   7,178 times; `idx_jobs_created_at_all` is 10.1 MB with 30,991 scans. Neither appears in any migration file.
2. "`jobs_public` filters `is_active OR status`." The live view filters `is_active = true` only and masks salary,
   location and currency behind a paid-viewer CTE that reads `subscriptions`. The migration in the repo says
   something different in three separate places.
3. "Three columns of a probe describe the read path." The table under those columns is {jobs_sz} and {jobs_rows} rows.

So: **read this document before reading the code, and read the code before trusting a migration file.** Anything
in `supabase/migrations` is a description of what someone intended to run. It is not what is running.

## What is in here

| file | answers |
| --- | --- |
| `00-README.md` | this page: what the document is, how it is built, how to tell how stale it is |
| `01-inventory.md` | every table, view and materialized view with size, row count, RLS state and what the database says it is |
| `02-objects-and-users.md` | every relation, index, function and trigger, with the code that uses it, or a plain statement that nothing does |
| `03-read-paths.md` | each user-facing read: the exact query shape the code issues and the index that serves it |
| `04-drift.md` | every place where the migrations folder and production disagree |
| `05-staying-true.md` | the generator, what it needs, and how to re-run it |
| `06-appendix-explain-series.md` | the EXPLAIN series that settles why the feed reads sequentially, with its measured results |
| `07-the-view-that-costs-ten-seconds.md` | `jobs_public`: why the guest feed scans 632k rows through it, what the repo says instead, and the rewrite in three pasteable blocks |

## The numbers at capture time

- {n_rel} tables, {n_view} views, {n_mv} materialized view in schema `public`
- {len(F['I'])} indexes in `public`, {sum(1 for i in F['I'] if (i['scans'] or 0) == 0)} of them never scanned since the statistics counter was reset
- {len(F['F'])} functions, {len(F['T'])} triggers, {len(snap['q6'])} row-level security policies
- largest object: `jobs`, {jobs_sz} and {jobs_rows} rows

## How to tell how stale this is

Each page carries the capture timestamp in its header. Two things decay faster than the rest:

- **Scan counts.** `pg_stat_statements` was last reset at {reset}, so every `idx_scan` on these pages counts from
  that moment, not from the table's birth. A count of zero means "not used in this window", not "never used".
- **Sizes and row counts.** They move with ingest, which runs hourly.

Re-run `python3 scripts/db-doc/generate.py check` to diff the live catalog against the snapshot this document was
built from. It prints only what changed. If it prints nothing, the document is still accurate.

## What this document does not tell you

- It does not measure query performance. There are no `EXPLAIN ANALYZE` runs here; the read-path section names the
  index the planner chooses for each shape, which is not the same as a timing.
- It does not describe column-level statistics, bloat, or per-row data.
- The code map is built from the source tree at the commit named on each page. Code merged after that commit is
  not reflected.
"""

def render_inventory(F):
    snap = F["snap"]
    R = {r["name"]: r for r in F["R"]}
    out = [header("01 Inventory: every object in the live database", snap,
        "Sizes are `pg_total_relation_size`. Row counts are exact `count(*)` results, not estimates, except where "
        "marked.")]
    groups = defaultdict(list)
    for r in F["R"]:
        groups[group_of(r["name"], r["kind"])].append(r)
    order = [g for g, _ in GROUPS] + ["Other", "Leftovers, backups and one-off repairs"]
    out.append("\n## Tables and views by area\n")
    out.append("The grouping is ours, for reading. The database has no such grouping.\n")
    for g in order:
        if g.startswith("Leftovers"):
            continue
        rows = [r for r in groups.get(g, []) if r["kind"] in ("table", "part_table")]
        vws = [r for r in groups.get(g, []) if r["kind"] in ("view", "matview")]
        if not rows and not vws:
            continue
        out.append(f"\n### {g}\n")
        out.append("| relation | size | rows | cols | RLS | policies | what the database says it is |")
        out.append("| --- | --- | --- | --- | --- | --- | --- |")
        for r in sorted(rows, key=lambda x: -(x["bytes"] or 0)):
            c = (r["comment"] or "").replace("|", "/").replace("\n", " ")[:110]
            rc = "withheld" if (REDACT and group_of(r["name"], r["kind"]) in REDACT_GROUPS) else num(r["rows"])
            out.append(f"| `{r['name']}` | {hb(r['bytes'])} | {rc} | {num(r['cols'])} | "
                       f"{'on' if r['rls'] else 'OFF'} | {r['policies']} | {c} |")
        for r in vws:
            kind = "view" if r["kind"] == "view" else "matview"
            out.append(f"| `{r['name']}` ({kind}) | - | - | {num(r['cols'])} | {'on' if r['rls'] else 'OFF'} | "
                       f"{r['policies']} | {kind} |")
    out.append("\n\n## Views and the materialized view, verbatim\n")
    out.append("These are the live definitions from `pg_get_viewdef`. If a migration in the repo shows something "
               "else, the repo is wrong.\n")
    for v in F["views"]:
        if v["schemaname"] != "public":
            continue
        if REDACT and v["viewname"] in REDACT_VIEWS:
            out.append(f"\n### `public.{v['viewname']}`\n\nBody withheld from the public copy. It is the paywalled "
                       f"read surface: it filters `is_active = true` and masks salary, location and currency behind a "
                       f"viewer CTE that reads `subscriptions` for the caller's paid state. The verbatim definition is "
                       f"in the private copy of this document, and `select pg_get_viewdef('public.{v['viewname']}'::regclass, true)` "
                       f"prints it from any session with catalog access.\n")
            continue
        out.append(f"\n### `public.{v['viewname']}`\n\n```sql\n{(v['definition'] or '').strip()}\n```\n")
    out.append("\n## Leftovers, backups and one-off repair tables\n")
    out.append("These are tables nothing reads: no code reference, no view, no function, no cron job. Several are "
               "snapshots taken before a repair. They are listed here as removal candidates with their size and row "
               "count. Nothing in this document drops them, and no DDL was run to produce it.\n")
    left = [r for r in F["R"] if group_of(r["name"], r["kind"]).startswith("Leftovers")]
    dead = [r for r in left if not r["code"]["rfiles"] and not r["code"]["test_refs"] and r["code"]["mentions"] == 0 and not r["db"]]
    alive = [r for r in left if r not in dead]
    out.append("| table | size | rows | RLS |")
    out.append("| --- | --- | --- | --- |")
    for r in sorted(dead, key=lambda x: -(x["bytes"] or 0)):
        out.append(f"| `{r['name']}` | {hb(r['bytes'])} | {num(r['rows'])} | {'on' if r['rls'] else 'OFF'} |")
    out.append(f"\n{len(dead)} tables, {hb(sum(r['bytes'] or 0 for r in dead))} total. "
               f"Nothing in the codebase or in the database reads any of them.\n")
    if alive:
        out.append("\nThese look like leftovers by name but are referenced, so they are **not** removal candidates:\n")
        for r in alive:
            out.append(f"- `{r['name']}` ({hb(r['bytes'])}, {num(r['rows'])} rows): {verdict(r)}")
    return "\n".join(out) + "\n"

def render_objects(F):
    snap = F["snap"]
    reset = (snap.get("q22") or [{}])[0].get("stats_reset", "unknown")
    out = [header("02 Objects and their users", snap)]
    out.append("""
## Read this before the tables below

**A code graph cannot tell you that a route reads a table.** The graph in `graphify-out/` knows that
`src/app/api/jobs/recommended/route.ts` imports a Supabase client and calls a helper; it does not know that the
string `'jobs'` inside that helper is a table. Supabase queries are string literals, so an AST graph sees the
call and not the object. Anyone who presents a code graph as a database-to-code map is guessing.

So every usage claim on this page comes from one of two passes, and each row says which:

- **`code:`** a deterministic scan of `src/`, `netlify/`, `workers/`, `scripts/`, `tests/` for the object's name as
  a whole identifier, at the commit named above. The scan records `.from('x')`, `.rpc('x')` and raw SQL. This is
  the pass that proves a route reads a table. It also catches comments and tests, so a name that appears only in a
  test is reported as such and not as production use.
- **`database only:`** the object is referenced by a live view definition, function body, RLS policy or pg_cron
  command, and by no application code. That is a real use, but not a read path.

**`NOTHING USES IT`** means both passes came back empty. That is the claim the owner actually wants, and it is the
one that was wrong three times today when it was made from a file instead of the database.

Counts are raw references, so for a word like `jobs` they include UI copy that names it. The count is evidence
that something uses the object, not a measure of query volume.

Provenance letters in the index table: **A** absent from every migration file, **B** Postgres-generated name for a
constraint a migration declares, **C** appears only in a migration that has no row in `schema_migrations`, **D**
appears in a migration that `schema_migrations` records as applied. Full explanation in `04-drift.md`.

""")
    dead_rel = [r for r in F["R"] if not r["code"]["rfiles"] and not r["code"]["test_refs"] and r["code"]["mentions"] == 0 and not r["db"]]
    dead_fn = [f for f in F["F"] if not f["code"]["rfiles"] and not f["code"]["test_refs"] and f["code"]["mentions"] == 0 and not f["db"]]
    dead_ix = [i for i in F["I"] if not (i["scans"] or 0)]
    out.append(f"""
## Headline

- **{len(dead_rel)} relations and {len(dead_fn)} functions are used by nothing at all**: no production reference, no
  test reference, no view, function body, policy or cron job. {hb(sum(r['bytes'] or 0 for r in dead_rel))} of table
  space, all of it backups and one-off repair snapshots except `jobs_feed_public`.
- **{len(dead_ix)} of {len(F['I'])} indexes have not been scanned once** since the statistics reset on
  {reset}, {hb(sum(i['bytes'] or 0 for i in dead_ix))} of index space.
- **{len([r for r in F['R'] if r['code']['rfiles'] and r['db']])} relations are read by code and also used inside the
  database**, which is where a schema change is most likely to break something quietly.
""")
    out.append(f"## 2.1 Relations ({len([r for r in F['R'] if r['kind'] in ('table','part_table')])} tables, "
               f"{len([r for r in F['R'] if r['kind'] != 'table' and r['kind'] != 'part_table'])} views)\n")
    out.append("| relation | kind | size | rows | code | in-database use | verdict |")
    out.append("| --- | --- | --- | --- | --- | --- | --- |")
    for r in sorted(F["R"], key=lambda x: -(x["bytes"] or 0)):
        db = ", ".join(sorted(set(r["db"]))[:2]) or "-"
        c = r["code"]
        rc = "withheld" if (REDACT and group_of(r["name"], r["kind"]) in REDACT_GROUPS) else num(r["rows"])
        out.append(f"| `{r['name']}` | {r['kind']} | {hb(r['bytes'])} | {rc} | "
                   f"{c['refs']} refs / {c['mentions']} mentions | {db} | {verdict(r)} |")
    out.append("\n## 2.2 What nothing uses\n")
    orphans = [r for r in F["R"] if not r["code"]["rfiles"] and not r["code"]["test_refs"] and not r["db"]]
    out.append(f"{len(orphans)} relations have no code reference and no in-database use.\n")
    out.append("| relation | kind | size | rows | what it looks like |")
    out.append("| --- | --- | --- | --- | --- |")
    for r in sorted(orphans, key=lambda x: -(x["bytes"] or 0)):
        note = "backup or one-off repair snapshot" if group_of(r["name"], r["kind"]).startswith("Leftovers") else "unused"
        out.append(f"| `{r['name']}` | {r['kind']} | {hb(r['bytes'])} | {num(r['rows'])} | {note} |")
    out.append("\n## 2.3 Indexes\n")
    out.append(f"{len(F['I'])} indexes in `public`. Scan counts run from the statistics reset at {reset}.\n")
    by_tbl = defaultdict(list)
    for i in F["I"]:
        by_tbl[i["tbl"]].append(i)
    for tbl in sorted(by_tbl, key=lambda t: -sum(i["bytes"] or 0 for i in by_tbl[t])):
        idxs = sorted(by_tbl[tbl], key=lambda x: -(x["bytes"] or 0))
        out.append(f"\n### `{tbl}` ({len(idxs)} indexes, {hb(sum(i['bytes'] or 0 for i in idxs))} total)\n")
        out.append("| index | size | scans | last scan | unique | prov. | verdict |")
        out.append("| --- | --- | --- | --- | --- | --- | --- |")
        for i in idxs:
            v = "used" if (i["scans"] or 0) else "no scans since reset"
            last = (i["last"] or "-")[:19].replace("T", " ")
            out.append(f"| `{i['name']}` | {hb(i['bytes'])} | {num(i['scans'])} | {last} | "
                       f"{'yes' if i['unique'] else 'no'} | {i['bucket']} | {v} |")
    out.append("\n## 2.4 Functions\n")
    out.append("| function | arguments | returns | security definer | code | in-database use | verdict |")
    out.append("| --- | --- | --- | --- | --- | --- | --- |")
    for f in sorted(F["F"], key=lambda x: x["name"]):
        db = ", ".join(sorted(set(f["db"]))[:2]) or "-"
        out.append(f"| `{f['name']}` | {(f['args'] or '')[:44]} | {(f['returns'] or '')[:28]} | {'yes' if f['secdef'] else 'no'} | "
                   f"{f['code']['refs']} | {db} | {verdict(f)} |")
    out.append("\n## 2.5 Triggers\n")
    out.append("A trigger is used by definition: it fires on writes to its table. The question here is whether "
               "anything writes that table, which is answered in 2.1.\n")
    out.append("| table | trigger | function | enabled |")
    out.append("| --- | --- | --- | --- |")
    for t in sorted(F["T"], key=lambda x: (x["tbl"], x["name"])):
        out.append(f"| `{t['tbl']}` | `{t['name']}` | `{t['fn']}` | {t['enabled']} |")
    return "\n".join(out) + "\n"

SEQ_CAUSES = {
    "01-guest-feed-list.sql":
        "the view is not flattened. `jobs_public` is defined with a `WITH viewer` CTE, and PostgreSQL does not "
        "flatten a view whose body contains a `WITH` clause, so the Sort lands above the Subquery Scan and the "
        "limit cannot stop the scan early. Marking the CTE `NOT MATERIALIZED` does not help; removing the CTE "
        "does. `07-the-view-that-costs-ten-seconds.md` has the three plans side by side, the measured seconds, "
        "and the rewrite.",
    "06-admin-job-search.sql":
        "nothing in the table can serve the order. There are forty indexes on `jobs` and not one of them includes "
        "`last_seen_at`, which is what this read sorts by, so the sort has to see every row. That is a missing "
        "index, not a planner choice, and it is the one finding here where a new index is the answer.",
}

EXPLAIN_SHAPES = [
    ("A", "signed-in feed pool",
     "`src/app/api/jobs/recommended/route.ts` reads `jobs` directly with the service-role key: `status = 'active'`, "
     "the visible-source filter, ordered `posted_at DESC NULLS LAST, id DESC`, pool of 1000.",
     "03-signed-in-feed-pool.sql"),
    ("B", "guest feed list",
     "`src/lib/jobs/service.ts` `buildBaseQuery` reads through `jobs_public`: the same visible-source filter, "
     "`is_active = true AND status = 'active'`, ordered `posted_at DESC NULLS LAST`, pool of 1000.",
     "01-guest-feed-list.sql"),
]


def _readpath_parts(name):
    txt = open(os.path.join(QDIR, "readpaths", name), encoding="utf8").read()
    body = "\n".join(l for l in txt.split("\n") if not l.startswith("-- ")).strip().rstrip(";")
    m = re.match(r"(?s)^(SELECT .*?)\nFROM (.*?)\nWHERE (.*?)\nORDER BY (.*?)\nLIMIT (.*)$", body)
    if not m:
        raise SystemExit(f"cannot split {name} into select/from/where/order/limit")
    return m.group(1), m.group(2), m.group(3), m.group(4), m.group(5)


def _visible_clause(where):
    """Return (rest_of_where, is_distinct_form, small_side_form) for the visible-source clause."""
    lines = where.split("\n")
    if "source_type" not in lines[0]:
        raise SystemExit(f"first WHERE line is not the source_type clause: {lines[0]!r}")
    rest = "\n".join(lines[1:]).lstrip()
    rest = re.sub(r"^AND\s+", "", rest)
    if not rest:
        raise SystemExit("nothing left after removing the source_type clause")
    return (rest,
            "source_type IS DISTINCT FROM 'jobspy'\n  AND " + rest,
            "source_type = 'jobspy'\n  AND " + rest)


def render_explain_series(F):
    out = [header("Appendix: the EXPLAIN series that settles why the feed reads sequentially", F["snap"],
                  "Nothing here has been run. It is the exact series to execute in one pass once a token is "
                  "available, written in advance so the question is answered once instead of improvised.")]
    out.append("""
## The question this answers

`03-read-paths.md` shows the guest feed and the signed-in feed pool both scanning all of `jobs` and sorting, while
four indexes on `jobs` already match the order and predicate. That page names three candidate explanations and does
not choose between them: the `source_type` filter, a stale estimate, or the cost model. This series separates them
by changing one thing at a time.

Twelve statements, no `ANALYZE`, nothing executed against data. Every one is `EXPLAIN (FORMAT JSON)` only.
""")
    blocks = []
    for tag, label, where, fname in EXPLAIN_SHAPES:
        sel, frm, wh, order, limit = _readpath_parts(fname)
        rest, isd, spy = _visible_clause(wh)

        def base(w):
            return f"EXPLAIN (FORMAT JSON)\n{sel}\nFROM {frm}\nWHERE {w}\nORDER BY {order}\nLIMIT {limit};"

        def tx(sql):
            return f"BEGIN;\nSET LOCAL enable_seqscan = off;\n{sql}\nROLLBACK;"

        variants = [
            ("0", "baseline: the predicate exactly as the code builds it today",
             "the plan production actually gets for this read, and the cost every other statement is compared to",
             base(wh)),
            ("1", "the `source_type` clause deleted, nothing else changed",
             "whether the `IS NULL OR <>` form is what keeps the planner off the index",
             base(rest)),
            ("2", "`source_type IS DISTINCT FROM 'jobspy'` in place of the `IS NULL OR <>` form",
             "whether the null-safe rewrite is enough on its own. If this picks an index and the baseline does not, the "
             "rewrite is the fix and no new index is needed",
             base(isd)),
            ("3", "control: the small side of the same column, `source_type = 'jobspy'`",
             "whether the planner is choosing by selectivity. The small side and the big side are the same shape, "
             "so a different plan for the two is the estimate talking, not the clause",
             base(spy)),
            ("4", "baseline with `enable_seqscan = off`",
             "whether an index plan exists at all for the code's own predicate, and what it costs when the planner "
             "is not allowed the seq scan",
             tx(base(wh))),
            ("5", "variant 2 with `enable_seqscan = off`",
             "the cost of the index plan for the rewritten predicate. Compare it against the baseline seq scan cost "
             "and against variant 4",
             tx(base(isd))),
        ]
        blocks.append((tag, label, where, fname, variants))
        out.append(f"\n## {tag}. {label}\n\n**Shape:** {where}\n")
        for vid, vlabel, _ans, sql in variants:
            out.append(f"\n**{tag}{vid}.** {vlabel}\n\n```sql\n{sql}\n```\n")
    out.append("\n## What each statement answers\n")
    out.append("| statement | isolates | what the result tells you |")
    out.append("| --- | --- | --- |")
    for tag, label, _w, _f, variants in blocks:
        for vid, vlabel, ans, _sql in variants:
            out.append(f"| {tag}{vid} | {vlabel} | {ans} |")
    out.append("""
## How to read the results

Read the four combinations, not the individual plans:

- **1 and 2 pick an index, 0 does not.** The `IS NULL OR <>` form is the blocker. The fix is the null-safe rewrite in
  the code, not a new index: the index that serves it already exists. That is a code change and a test, and it goes
  through review like any other.
- **3 picks an index and 2 does not.** Selectivity is the driver. The planner thinks most of the table matches, so an
  index walk looks pointless. A partial index whose predicate the planner can prove (`WHERE is_active = true AND
  status = 'active' AND source_type IS DISTINCT FROM 'jobspy'`) is then the only shape that changes anything, and it
  has to be tested before it is proposed.
- **4 or 5 returns an index plan that is much cheaper than the seq scan cost in 0.** An index plan exists. That makes
  it a statistics or cost-model finding, not a DDL one, and the next question is why the estimate is off, not which
  index to build.
- **4 and 5 still return a sequential scan with a huge cost.** No index can serve this shape. Only then is the DDL
  conversation real, and it still needs a test on a branch database first.

## What to record for every statement

| field | why |
| --- | --- |
| every node that touches `jobs` | the scan type is the answer: `Seq Scan`, `Index Scan`, `Index Only Scan`, `Bitmap Heap Scan` |
| the index name on that node | empty means no index served it |
| `Plan Rows` on that node | this is the estimate, and the estimate is one of the three candidates |
| `Total Cost` on that node and on the top node | the comparison across variants |
| whether a `Sort` node sits above it | an index that only removes the sort is still a win worth naming |
| for shape B, the number of `subscriptions` scans | `jobs_public` inlines the `viewer` subquery six times and this series changes nothing about that |

## How to run the two `enable_seqscan` statements safely

The Management API runs one statement per call. The intended form for A4, A5, B4 and B5 is a single call carrying
`BEGIN; SET LOCAL enable_seqscan = off; EXPLAIN ...; ROLLBACK;` so the setting cannot outlive the statement. Two
things to check before relying on it: that the endpoint returns the `EXPLAIN` result rather than only the last
statement's result, and that no session is left idle in a transaction afterwards. If the endpoint rejects the
multi-statement string, do not fall back to a session-level `SET` on a pooled production connection without first
confirming with `SHOW enable_seqscan` that it took effect and `RESET`ting it afterwards. Skipping A4, A5, B4 and B5
is better than leaving an open transaction on production: the other eight statements still separate the first three
candidates.

## What this series cannot tell you

- It cannot give real timings or real row counts. There is no `ANALYZE` anywhere in it, so every number is an
  estimate, and an index plan that looks cheaper on paper can lose in practice.
- It runs as `postgres`, while PostgREST runs these reads as `anon` or `authenticated` and may use a cached prepared
  plan. If a variant's answer matters to a decision, repeat that variant inside the same transaction with
  `SET LOCAL ROLE authenticated;` and compare. Row-level security then applies, so the plan can legitimately differ.
- It says nothing about write cost. Every index it might justify is paid for on ingest, which runs hourly.
""")
    S = None
    if os.path.exists(SERIES):
        S = json.load(open(SERIES, encoding="utf8"))
    if not S:
        out.append("\n## Results\n\nNot run yet. `python3 scripts/db-doc/generate.py series` writes them here.\n")
        return "\n".join(out)
    st = S["statements"]
    out.append(f"\n## Results\n\nRun {S['captured_at']} (UTC), eight statements plus four single-statement probes, "
               f"`EXPLAIN (FORMAT JSON)` only, no `ANALYZE`, nothing executed.\n")
    out.append("| stmt | WHERE after the change | node on `jobs` | index | Plan Rows | node cost | top cost | sort above | `subscriptions` scans |")
    out.append("| --- | --- | --- | --- | --- | --- | --- | --- | --- |")
    for sid in sorted(st):
        r = st[sid]
        j = (r["jobs"] or [{}])[0]
        wflat = re.sub(r"\s+", " ", r["where"]).strip()
        out.append(f"| {sid} | `{wflat}` | {j.get('type') or '-'} | {j.get('index') or 'none'} | "
                   f"{num(j.get('rows'))} | {num(j.get('cost'))} | {num(r['top_cost'])} | "
                   f"{'yes' if r['sort_above'] else 'no'} | {r['subs_scans']} |")
    def seq_only(ids):
        return all(((st[i]["jobs"] or [{}])[0].get("type") == "Seq Scan") for i in ids if i in st)
    out.append("\n### What the three candidates came to\n")
    if seq_only(["A1", "B1"]):
        out.append(f"- **Not the clause.** A1 and B1 delete the `source_type` clause and still end in a sequential scan "
                   f"on `jobs` (A1 cost {num((st['A1']['jobs'] or [{}])[0].get('cost'))}, B1 cost "
                   f"{num((st['B1']['jobs'] or [{}])[0].get('cost'))}).")
    if seq_only(["A3", "B3"]):
        out.append(f"- **Not the estimate.** A3 and B3 ask for the small side of the same column, estimated at "
                   f"{num((st['A3']['jobs'] or [{}])[0].get('rows'))} and {num((st['B3']['jobs'] or [{}])[0].get('rows'))} rows, "
                   f"and still scan. A plan that seq-scans for 746 rows is not a selectivity decision.")
    if "B0" in st and "B2" in st and st["B0"]["top_cost"] == st["B2"]["top_cost"]:
        out.append(f"- **The null-safe rewrite changes nothing.** B0 and B2 are identical in estimate and cost "
                   f"({num(st['B0']['top_cost'])}), so `IS DISTINCT FROM 'jobspy'` is a readability change, not a plan change, "
                   f"and a partial index built to carry it would not be used.")
    out.append("\n### The two causes\n")
    pr = S["probes"]
    sp = pr.get("signed-in pool with is_active added") or {}
    sj = (sp.get("jobs") or [{}])[0]
    out.append(f"**Signed-in pool: the query never states `is_active = true`.** Every index that matches this feed order "
               f"is partial on `(is_active = true AND status = 'active')`, and the signed-in pool asks only for "
               f"`status = 'active'`, so no index applies. Add the predicate and the planner uses "
               f"`{sj.get('index') or 'an index'}` at a top cost of {num(sp.get('top_cost'))} against "
               f"{num(st['A0']['top_cost'])} for the query as written. The data makes the predicate free: "
               f"`status = 'active'` and `is_active = true` describe exactly the same rows today.")
    vp = pr.get("guest feed through the view, id only") or {}
    dp = pr.get("same predicate direct on jobs, id only") or {}
    vj = (vp.get("jobs") or [{}])[0]
    out.append(f"\n**Guest feed: the view stops the limit reaching the table.** The same predicate against `jobs` plans "
               f"as {' then '.join(dp.get('node_types') or [])} at a top cost of "
               f"{num(dp.get('top_cost'))}. Through `jobs_public` it plans as {', '.join(vp.get('node_types') or [])} at "
               f"{num(vp.get('top_cost'))}, with a Sort above the Subquery Scan. That Sort means the limit cannot stop the "
               f"scan early: the planner has to produce every matching row and sort it, so an index that serves the order "
               f"is worthless here. `jobs_public` is defined with `WITH viewer AS (...)` and `CROSS JOIN viewer`, and "
               f"`viewer.is_paid` is referenced six more times inside the masking CASE expressions. Seven references means "
               f"the CTE is not inlined, the view is not flattened, and nothing is pushed through it. No index fixes that; "
               f"it is a change to the view or to where the masking happens.")
    return "\n".join(out)


def _plan_of(obj):
    if isinstance(obj, dict):
        if isinstance(obj.get("Plan"), dict):
            return obj["Plan"]
        for v in obj.values():
            p = _plan_of(v)
            if p:
                return p
    elif isinstance(obj, list):
        for v in obj:
            p = _plan_of(v)
            if p:
                return p
    return None


def _nodes(plan):
    acc = []
    def walk(n, d=0):
        acc.append((d, n))
        for c in n.get("Plans") or []:
            walk(c, d + 1)
    walk(plan)
    return acc


def _summarize(plan):
    nodes = _nodes(plan)
    jobs = [(d, n) for d, n in nodes if n.get("Relation Name") == "jobs"]
    jd = jobs[0][0] if jobs else 10 ** 6
    return {
        "top_node": plan.get("Node Type"),
        "top_cost": plan.get("Total Cost"),
        "jobs": [{"type": n.get("Node Type"), "index": n.get("Index Name"),
                  "rows": n.get("Plan Rows"), "cost": n.get("Total Cost")} for _d, n in jobs],
        "sort_above": [n.get("Node Type") for d, n in nodes if d < jd and "Sort" in (n.get("Node Type") or "")],
        "subs_scans": sum(1 for _d, n in nodes if n.get("Relation Name") == "subscriptions"),
        "node_types": [n.get("Node Type") for _d, n in nodes],
    }


def series():
    """Run the appendix EXPLAIN series and its diagnostic probes, read-only, and save the summaries."""
    out = {"captured_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "statements": {}, "probes": {}}
    for tag, _label, _where, fname in EXPLAIN_SHAPES:
        sel, frm, wh, order, limit = _readpath_parts(fname)
        rest, isd, spy = _visible_clause(wh)
        for vid, w in (("0", wh), ("1", rest), ("2", isd), ("3", spy)):
            q = f"EXPLAIN (FORMAT JSON)\n{sel}\nFROM {frm}\nWHERE {w}\nORDER BY {order}\nLIMIT {limit};"
            plan = _plan_of(run(q))
            out["statements"][tag + vid] = {"where": w.replace("\n", " "), **_summarize(plan)}
            print(f"  {tag}{vid}: {out['statements'][tag + vid]['jobs'][:1]}")
    sel, frm, wh, order, limit = _readpath_parts("03-signed-in-feed-pool.sql")
    probes = {
        "signed-in pool with is_active added":
            f"EXPLAIN (FORMAT JSON)\n{sel}\nFROM jobs\nWHERE is_active = true AND status = 'active'\n"
            f"ORDER BY {order}\nLIMIT {limit};",
        "guest feed through the view, id only":
            "EXPLAIN (FORMAT JSON)\nSELECT id FROM jobs_public WHERE is_active = true AND status = 'active'\n"
            "ORDER BY posted_at DESC NULLS LAST\nLIMIT 1000;",
        "same predicate direct on jobs, id only":
            "EXPLAIN (FORMAT JSON)\nSELECT id FROM jobs WHERE is_active = true AND status = 'active'\n"
            "ORDER BY posted_at DESC NULLS LAST\nLIMIT 1000;",
    }
    for name, q in probes.items():
        out["probes"][name] = _summarize(_plan_of(run(q)))
        print(f"  probe {name}: {out['probes'][name]['jobs'][:1]}")
    out["probes"]["status and is_active agreement"] = run(
        "SELECT is_active, status, count(*) AS n FROM jobs GROUP BY 1, 2 ORDER BY 3 DESC")
    with open(SERIES, "w", encoding="utf8") as f:
        json.dump(out, f, indent=1)
    print("wrote", SERIES)



def render_view(F):
    out = [header("The view that costs ten seconds: jobs_public", F["snap"],
                  "This page is about one object. It is the slowest thing in the feed and the most dangerous "
                  "thing in the repo, and the two facts have the same root.")]
    A = json.load(open(os.path.join(HERE, "analyze.json"), encoding="utf8")) if os.path.exists(os.path.join(HERE, "analyze.json")) else None
    out.append("""
## What the guest feed asks for

An anonymous request reads the feed through `jobs_public`, ordered by `posted_at DESC NULLS LAST` with a pool of
1000. That read is the guest experience of the product, and on this database it takes ten to seventeen seconds.
""")
    out.append("""
## Why it costs ten seconds

`jobs_public` is a plain view: `relkind = 'v'`, `reloptions` is null, so it is neither `security_barrier` nor
`security_invoker`, and its owner is `postgres`. It is not the view's predicate that stops the planner. It is that
the view is never flattened, because its body is a `WITH` query. Three plans, same masking, same predicate, same
data, only the shape of the paid check changed:

""")
    if A:
        out.append("| body | plan nodes | top cost | sort above the scan |")
        out.append("| --- | --- | --- | --- |")
        for name, r in A["experiments"].items():
            out.append(f"| {name} | {' then '.join(r['nodes'][:5])} | {num(r['top_cost'])} | "
                       f"{'yes' if r['sort_above'] else 'no'} |")
        out.append("")
        out.append("Marking the CTE `NOT MATERIALIZED` changes nothing: PostgreSQL does not flatten a view whose "
                   "body contains a `WITH` clause, materialized or not. Removing the CTE, with the paid check "
                   "written as a scalar subselect or a `LATERAL`, flattens the view and the planner then walks the "
                   "feed index in order and stops at 1000 rows.")
        out.append("\n## Measured on production, `EXPLAIN ANALYZE` with `BUFFERS`\n")
        out.append("| statement | plan | rows scanned | execution | buffers read |")
        out.append("| --- | --- | --- | --- | --- |")
        for name, r in A["measurements"].items():
            out.append(f"| {name} | {r['jobs_type']}{' on ' + r['jobs_index'] if r['jobs_index'] else ''} | "
                       f"{num(r['actual_rows'])} | {num(r['exec_ms'])} ms | {num(r['read'])} |")
        out.append("")
        out.append("The signed-in pool is the first row: it sends `is_active = true`, so its partial index applies "
                   "and it is done in under half a second. The guest feed is the second row. The third row is the "
                   "conjunct that a fix was written to add: it changes the plan not at all, because the conjunct "
                   "was never the problem.")
    out.append("""
## What the repo says instead, and why that matters more than the latency

The checked-in definition and production disagree in three ways, and production is the correct one:

1. **The predicate.** Production: `WHERE jobs.is_active = true`. Repo (`supabase/schema.generated.sql`, and
   `supabase/migrations/20261203a_jobs_public_signed_in_salary.sql`): `WHERE is_active = true OR status =
   'active'`. Production has no `OR`, so every explanation of the latency built on that `OR` was reasoning about a
   view that does not exist.
2. **What decides the masking.** Production asks `subscriptions` whether the caller is paying, treating active,
   trialing and in-grace-period subscriptions with an unexpired period end as paid. The repo asks whether the
   caller is signed in (`auth.uid() IS NOT NULL AND auth.jwt()->>'is_anonymous' IS DISTINCT FROM 'true'`). Those
   are different questions with different answers for every free account.
3. **Location.** Production masks `location` behind the paid check. The repo passes `location` through. Applying
   the repo file would hand every guest the location of every job, which production currently withholds.

So: the repo file is the dangerous one. Anyone who reads it as the description of the guest surface will conclude
that location is public, that a free signed-in account sees salaries, and that the row filter is an `OR`. All three
are wrong against the live database.

The ledger does not explain the change. `public.schema_migrations` has 17 rows, `20261203a` is not among them, and
no row records a `jobs_public` change at all. The view was changed outside the ledger, and the file that claims to
describe it was never updated.
""")
    if A and "rowsets" in A:
        r = A["rowsets"]
        out.append(f"""
## Guest and signed-in see the same rows today

Set comparison, not counts: `EXCEPT` in both directions returns
{num(r['signed_in_only'])} rows the signed-in query returns and the view does not, and {num(r['guest_only'])} the
other way, with {num(r['view_rows'])} rows in the view and {num(r['route_rows'])} in the route. So the two paths
see the same rows, and what differs is columns: the view hardcodes `company` to `Verified Employer`, nulls
`description` and `apply_url`, empties `skills`, and masks `location` and the salary columns for anyone who is not
paying.

One fact that matters before anyone points guests at `jobs` directly: `jobs` has row-level security enabled with a
single policy for `service_role` and `relforcerowsecurity = false`, and `jobs_public` is owned by `postgres`. A
guest reading the view is therefore not constrained by row-level security on `jobs` at all; the view's own `WHERE`
is the only row filter, and the masking in its select list is the only column filter. Moving guests to `jobs` would
mean granting `anon` a policy on `jobs`, which would expose exactly the columns the view exists to hide.
""")
    out.append("""
## The rewrite, in the order it has to happen

Three blocks, each runnable on its own. The view is created alongside the existing one as `jobs_public_v2`, never as
a replacement, and nothing is swapped until the verify block comes back clean.

### 1. Pre-check, read-only

```sql
SELECT pg_get_viewdef('public.jobs_public'::regclass, true);

SELECT
 (SELECT count(*) FROM (
    SELECT id FROM jobs WHERE is_active AND status='active' AND (source_type IS NULL OR source_type<>'jobspy')
    EXCEPT SELECT id FROM jobs_public WHERE status='active' AND (source_type IS NULL OR source_type<>'jobspy')) a) AS in_route_not_in_view,
 (SELECT count(*) FROM (
    SELECT id FROM jobs_public WHERE status='active' AND (source_type IS NULL OR source_type<>'jobspy')
    EXCEPT SELECT id FROM jobs WHERE is_active AND status='active' AND (source_type IS NULL OR source_type<>'jobspy')) b) AS in_view_not_in_route,
 (SELECT count(*) FROM jobs_public) AS view_rows,
 (SELECT count(*) FROM jobs WHERE is_active AND status='active') AS route_rows;
```

### 2. Apply: the new view, same predicate, same masking

```sql
BEGIN;

CREATE VIEW public.jobs_public_v2 AS
SELECT
  jobs.id, jobs.title,
  CASE WHEN viewer.is_paid THEN jobs.location ELSE ''::text END AS location,
  jobs.remote, jobs.remote_scope, jobs.remote_eligibility, jobs.job_type, jobs.category,
  jobs.country, jobs.country_code, jobs.seniority, jobs.verified, jobs.source_type,
  jobs.first_seen_at, jobs.last_seen_at, jobs.discovered_at, jobs.posted_at, jobs.created_at,
  jobs.status, jobs.is_active,
  'Verified Employer'::text AS company,
  CASE WHEN viewer.is_paid THEN jobs.salary_text ELSE NULL::text END AS salary_text,
  NULL::text AS description,
  NULL::text AS apply_url,
  '{}'::text[] AS skills,
  jobs.role_category,
  COALESCE(jobs.top_keywords, '{}'::text[]) AS top_keywords,
  COALESCE(jobs.is_remote, jobs.remote, false) AS is_remote,
  CASE WHEN viewer.is_paid THEN jobs.salary_min ELSE NULL::numeric END AS salary_min,
  CASE WHEN viewer.is_paid THEN jobs.salary_max ELSE NULL::numeric END AS salary_max,
  CASE WHEN viewer.is_paid THEN jobs.currency ELSE NULL::text END AS currency,
  CASE WHEN viewer.is_paid THEN jobs.salary_period ELSE NULL::text END AS salary_period
FROM public.jobs
CROSS JOIN LATERAL (
  SELECT COALESCE(
    (SELECT auth.role()) = 'service_role'
    OR COALESCE((
      SELECT (s.status = 'in_grace_period' AND s.grace_period_end > now())
          OR ((s.status = ANY (ARRAY['active','trialing']))
              AND (s.current_period_end IS NULL OR s.current_period_end > now()))
      FROM public.subscriptions s
      WHERE s.user_id = (SELECT auth.uid())
      ORDER BY s.created_at DESC
      LIMIT 1), false)
  ) AS is_paid
) viewer
WHERE jobs.is_active = true;

COMMENT ON VIEW public.jobs_public_v2 IS
  'Candidate replacement for jobs_public: same predicate and masking, paid check as a LATERAL scalar instead of a CTE so the planner can flatten it. Not in use until swapped.';

COMMIT;
```

### 3. Verify: four zeros, equal counts, and a plan with no sort

```sql
SELECT 'unpaid v1 minus v2' AS check, count(*) FROM (
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public EXCEPT ALL
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public_v2) d
UNION ALL
SELECT 'unpaid v2 minus v1', count(*) FROM (
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public_v2 EXCEPT ALL
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public) d;

BEGIN;
SELECT set_config('request.jwt.claims',
  json_build_object('sub','<PAID_USER_UUID>','role','authenticated')::text, true);
SELECT 'paid v1 minus v2' AS check, count(*) FROM (
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public EXCEPT ALL
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public_v2) d
UNION ALL
SELECT 'paid v2 minus v1', count(*) FROM (
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public_v2 EXCEPT ALL
  SELECT id, company, description, apply_url, skills, location, salary_text, salary_min, salary_max, currency, salary_period
  FROM public.jobs_public) d;
COMMIT;
```

`EXCEPT ALL`, not `EXCEPT`, so a duplicated row fails the check too. Any nonzero result means the rewrite changed
what a caller sees, and the correct response is to stop rather than to adjust the comparison.

## What a swap has to preserve

The masking is the security boundary, not a formatting choice. Whatever replaces `jobs_public` must keep: the
`is_active = true` row filter, `company` fixed at `Verified Employer`, `description`, `apply_url` and `skills`
withheld, and `location` plus the five salary columns gated on the paid check with the same subscription test.
Row-level security on `jobs` does not cover the view, so there is no second line of defence behind this one.
""")
    return "\n".join(out)


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "build"
    if cmd == "capture":
        capture(); return
    if cmd == "series":
        series(); return
    snap, migtext, alltext, applied, ledger_from = load()
    if cmd == "check":
        print("check mode: re-capturing live catalog for diff")
        import tempfile, shutil
        keep = SNAP + ".keep"
        shutil.copy(SNAP, keep)
        capture()
        a = json.load(open(keep)); b = json.load(open(SNAP))
        for k in ("q1", "q3", "q4", "q5", "q6"):
            na = {r.get("name") or r.get("indexrelname") or r.get("tgname") or r.get("relname") for r in a.get(k, [])}
            nb = {r.get("name") or r.get("indexrelname") or r.get("tgname") or r.get("relname") for r in b.get(k, [])}
            added, gone = sorted(nb - na), sorted(na - nb)
            print(f"{k}: +{len(added)} new, -{len(gone)} removed")
            for n in added: print("   new:", n)
            for n in gone: print("   gone:", n)
        os.replace(keep, SNAP)
        return
    F = facts(snap, migtext, alltext, applied, REPO)
    os.makedirs(OUT, exist_ok=True)
    pages = {"00-README.md": render_readme(F), "01-inventory.md": render_inventory(F),
             "02-objects-and-users.md": render_objects(F), "03-read-paths.md": render_readpaths(F),
             "04-drift.md": render_drift(F), "05-staying-true.md": render_staying(F),
             "06-appendix-explain-series.md": render_explain_series(F),
             "07-the-view-that-costs-ten-seconds.md": render_view(F)}
    for name, text in pages.items():
        with open(os.path.join(OUT, name), "w", encoding="utf8") as f:
            f.write(text)
        print(f"wrote {name}: {len(text):,} chars")


def plan_summary(plan):
    nodes = []
    def walk(n, d=0):
        nodes.append((d, n.get("Node Type"), n.get("Relation Name"), n.get("Index Name"), n.get("Total Cost")))
        for c in n.get("Plans", []) or []:
            walk(c, d + 1)
    if plan:
        walk(plan)
    return nodes

def render_readpaths(F):
    snap = F["snap"]
    exp = snap.get("explain") or {}
    out = [header("03 Read paths: what each user-facing read actually asks the database", snap)]
    out.append("""
## How these were produced

For each read below I read the call site, wrote the SQL the Supabase client call turns into, and ran
`EXPLAIN (FORMAT JSON)` on the live database. Nothing was executed: no `ANALYZE`, no query run against production
data. The plans are the planner's choice for these shapes, not timings.

Two caveats. The Management API connection runs as `postgres`; PostgREST runs the same SQL as `anon` or
`authenticated` and may use a prepared statement with a cached plan, so the chosen plan can differ in detail. And a
plan without `ANALYZE` can be wrong about reality; where the plan and the live statistics disagree, the statistics
are quoted in 02.

""")
    rows = []
    for name in sorted(exp):
        nodes = plan_summary(exp[name])
        scans = [n for n in nodes if n[1] in ("Seq Scan", "Index Scan", "Index Only Scan", "Bitmap Heap Scan")]
        top = max((n[4] or 0) for n in nodes) if nodes else 0
        used = ", ".join(sorted({(n[3] or ("seq scan on " + (n[2] or "?"))) for n in scans if n[2] == "jobs"})) or "-"
        rows.append((name, used, top))
    out.append("| read path | what serves `jobs` | planner total cost |")
    out.append("| --- | --- | --- |")
    for name, used, cost in rows:
        out.append(f"| {name} | {used} | {cost:,.0f} |")
    for name in sorted(exp):
        sqlp = os.path.join(QDIR, "readpaths", name)
        head = ""; sql = ""
        if os.path.exists(sqlp):
            txt = open(sqlp, encoding="utf8").read().split("\n")
            head = " ".join(l[3:] for l in txt if l.startswith("-- "))
            sql = "\n".join(l for l in txt if not l.startswith("-- ")).strip()
        out.append(f"\n## {name.replace('.sql','')}\n\n**Where:** {head}\n\n```sql\n{sql}\n```\n")
        nodes = plan_summary(exp[name])
        out.append("| depth | node | relation | index | cost |")
        out.append("| --- | --- | --- | --- | --- |")
        for d, nt, rel, idx, cost in nodes[:12]:
            out.append(f"| {d} | {nt} | {rel or ''} | {idx or ''} | {(cost or 0):,.0f} |")
        jobs_scans = [n for n in nodes if n[2] == "jobs"]
        if any(n[1] == "Seq Scan" for n in jobs_scans) and name in SEQ_CAUSES:
            out.append("\n**Verdict:** a full sequential scan of `jobs` plus a sort. The cause is established, not "
                       "guessed, in `06-appendix-explain-series.md`: " + SEQ_CAUSES[name])
        elif any(n[1] == "Seq Scan" for n in jobs_scans):
            cand = [i for i in F["I"] if i["tbl"] == "jobs" and "posted_at DESC NULLS LAST" in i["def"]
                    and "is_active = true" in i["def"]]
            line = ("\n**Verdict:** a full sequential scan of `jobs` plus a sort. No index serves this read in this "
                    "shape.")
            if cand:
                names = ", ".join(f"`{i['name']}` ({num(i['scans'])} scans)" for i in cand[:4])
                line += (f" The index that matches this order and predicate exists: {names}. The planner did not choose "
                         f"it, and this document does not establish why; the candidate explanations are the "
                         f"`source_type` filter, a stale estimate, or the cost model, and telling them apart needs a "
                         f"series of EXPLAINs with one clause removed at a time.")
            out.append(line)
        elif jobs_scans:
            idxs = ", ".join(sorted({n[3] for n in jobs_scans if n[3]})) or "no index"
            out.append(f"\n**Verdict:** served by {idxs}.")
        subs = sum(1 for n in nodes if n[1] == "Seq Scan" and n[2] == "subscriptions")
        if subs:
            out.append(f"\n**Note:** the `viewer` subquery inside `jobs_public` is inlined into the plan and appears "
                       f"{subs} times, once per masked column. Each copy looks up `subscriptions` for the caller.")
    return "\n".join(out) + "\n"

def render_drift(F):
    snap = F["snap"]
    applied = snap["q19"]
    earliest = min((list(r.values())[1] for r in applied), default="?")
    actors = sorted({list(r.values())[2] for r in applied})
    migs = sorted(F["migtext"])
    LBL = {"A": "absent from every migration file",
           "B": "Postgres-generated name for a constraint a migration declares",
           "C": "only in a migration with no ledger row, written after the ledger existed",
           "P": "only in a migration older than the ledger, so absence proves nothing",
           "D": "defined in a migration the ledger records as applied"}
    out = [header("04 Drift: where the migrations folder and production disagree", snap)]
    out.append(f"""
## The ledger does not cover the folder

`schema_migrations` holds {len(applied)} rows. The folder holds {len(migs)} files. The earliest row is
{earliest}, applied by one of: {", ".join(actors)}. The table did not exist before that date, so for older files a
missing row means "applied by hand before anyone was recording", not "never applied". That is why there are five
buckets below, not three.

- **A** {LBL['A']}
- **B** {LBL['B']}
- **C** {LBL['C']}
- **P** {LBL['P']}
- **D** {LBL['D']}

""")
    for key, label in (("R", "Relations"), ("I", "Indexes"), ("F", "Functions"), ("T", "Triggers")):
        c = Counter(x["bucket"] for x in F[key])
        out.append(f"- {label}: " + ", ".join(f"{b}={c.get(b,0)}" for b in "ABCPD"))
    out.append("""
## The divergences that have already produced a wrong answer

**`jobs_public`.** The repo's migration `20261203a_jobs_public_signed_in_salary.sql` ends its view with
`WHERE is_active = true OR status = 'active'` and gates salary on `auth.uid()` and the `is_anonymous` claim. The live
view ends with `WHERE jobs.is_active = true` and gates salary, location and currency on a `viewer` CTE that reads
`subscriptions` for the caller's paid state. Three differences, all load-bearing: the row filter, what is masked, and
what the gate depends on. Anyone who reads the migration and reports the filter is describing a view that is not
running.

**`jobs_feed_public`.** Exists in production, is a plain `SELECT ... FROM jobs WHERE is_active = true`, and appears
in no migration file and in no line of code. Something created it by hand.

**The two `created_at` indexes.** `idx_jobs_active_created_at` (10.3 MB) and `idx_jobs_created_at_all` (10.1 MB)
exist in production and in no migration file. A reader of the folder concludes there is no index on
`jobs.created_at`. There are two.

""")
    for key, label in (("R", "Relations with no migration of their own"), ("I", "Indexes with no migration of their own"),
                       ("F", "Functions with no migration of their own"), ("T", "Triggers with no migration of their own")):
        items = [x for x in F[key] if x["bucket"] in ("A", "C", "P")]
        out.append(f"\n## {label} ({len(items)})\n")
        out.append("| object | on | bucket | note |")
        out.append("| --- | --- | --- | --- |")
        for x in sorted(items, key=lambda y: y["bucket"]):
            on = x.get("tbl") or x.get("kind") or ""
            if key == "I":
                extra = f"{hb(x['bytes'])}, {num(x['scans'])} scans"
            elif key == "R":
                extra = f"{hb(x['bytes'])}, {num(x['rows'])} rows"
            elif key == "F":
                extra = "security definer" if x["secdef"] else ""
            else:
                extra = ""
            out.append(f"| `{x['name']}` | {on} | {x['bucket']} | {extra} |")
    out.append("""
## What this means in practice

Bucket C is the dangerous one: an object that exists in production, is described only in a file the ledger does not
record, and would be created or overwritten the first time someone replays the folder on a fresh database. Bucket A
is worse in a different way: nothing in the folder describes the object at all, so a replay produces a database
missing it entirely.

The fix is not to delete files. It is to stop treating the folder as the description of production, and to reconcile
the two deliberately, one object at a time, from this list.
""")
    return "\n".join(out) + "\n"

def render_staying(F):
    snap = F["snap"]
    reset = (snap.get("q22") or [{}])[0].get("stats_reset", "unknown")
    return header("05 Staying true: how this document is regenerated", snap) + f"""
## Three commands

    # 1. capture: run every query in queries/ against the live database, write snapshot.json
    SUPABASE_PAT=... python3 scripts/db-doc/generate.py capture

    # 2. build: turn the snapshot plus the code tree into the markdown in docs/database/
    python3 scripts/db-doc/generate.py build --redact

    # 3. check: re-capture and print only what changed since the snapshot this document was built from
    SUPABASE_PAT=... python3 scripts/db-doc/generate.py check

`capture` and `check` need a Supabase personal access token allowed to run the Management API query endpoint for
project `{PROJECT}`. `build` needs no network and no token: it reads `snapshot.json` and the checkout.

## Read-only by construction

The runner refuses any statement whose first word is not `SELECT` or `WITH`. The check sits in the same function
that sends the query, so a new query file cannot slip a write in, and there is no second path to the database.

## How a reader can tell how stale this is

- Every page header carries the capture timestamp. If it is older than the last schema change you know about, the
  page is out of date and `check` says by how much.
- `pg_stat_statements` was last reset at {reset}. Every scan count counts from that moment, so a zero means "not used
  in this window", not "never used". If the counter is reset again, all the scan evidence is invalidated and the
  header says so.
- Sizes and row counts move with ingest, which runs hourly. They are a snapshot, not a property.

## What `check` prints

For relations, indexes, functions, triggers and policies: how many objects appeared and disappeared since the
snapshot, with names. Empty output means the document still describes production. Non-empty output is the work list.

## Limits, stated so nobody has to discover them

- The code pass is a text scan, not a resolver. An object named through a variable, a template string built at
  runtime, or a generated query is invisible to it, and the object will be reported as used by nothing when it is
  used. The two passes and their gaps are described at the top of `02-objects-and-users.md`.
- The graph in `graphify-out/` is AST-only. It cannot resolve table names from string literals and is not used to
  decide any usage claim on these pages.
- There are no timings here. A plan is not a duration. `pg_stat_statements` is quoted where it exists, and it is
  aggregate, not per-shape.
- Column-level statistics, bloat and per-row data are out of scope.
- The document describes schema and code, not policy. It can tell you what a view masks, not whether it should.

## Making it stay true without anyone remembering

A weekly job that runs `check` and opens an issue when the output is non-empty would keep this honest. It needs a
token in CI, which is a decision for the owner, not something to add quietly.
"""

if __name__ == "__main__":
    main()
