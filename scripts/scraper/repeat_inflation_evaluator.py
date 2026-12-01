"""Row 39 offline half, DRY RUN ONLY: classify fixture ingestion rows into ledger categories, measure cross-source
repeat inflation, and count the fixture both ways a public daily number could be counted. It measures; it does not
choose. Which rule public stats adopts, any route change and any measurement on real data are owner-gated follow-ups,
NOT claimed here. No apply path, network, database client or caller in any run path.

Inputs (each versioned; anything else is refused):
  --stats         #973 fetch-stats-offline-v1 bundle (status OFFLINE_ONLY): one `fetch` row per board entry
  --jobs          repeat-inflation-job-rows-v1: job rows in the jobs-model shape {id, source, source_id,
                  source_job_id, dedupe_hash, created_at, discovered_at, is_active, status}
  --observations  repeat-inflation-observations-v1: re-sightings {source_id, source_job_id, seen_at}
  --now           fixture clock; --tz-offset fixed UTC offset such as +05:30 (named zones with DST are not
                  supported: the import list excludes zoneinfo); --days the dates to count, YYYY-MM-DD
The wall clock and the machine zone are never read.

Categories (every row lands in exactly one):
  fetch              one per #973 board entry (its fetchCount is echoed)
  canonical_vacancy  the earliest job row (created_at, then id) of a dedupe_hash: the vacancy's first arrival
  arrival            a later job row of the same dedupe_hash on a different source_id (a cross-source/board repeat)
  repost             a later job row of the same dedupe_hash on the same source_id under a new source_job_id
  source_id          a job row with no dedupe_hash, or an observation whose identity has no job row: an identity
                     with no canonical vacancy (dedupe_hash is advisory in the model; the row 39 note says so)
  update             an observation of an identity that has a job row created at or before seen_at
Arrivals = canonical_vacancy + arrival rows. Reposts are never arrivals.

Repeat inflation: overall = arrivals / canonical vacancies. Per source pair (source_id level, only pairs sharing at
least one vacancy) = arrivals on either source / distinct vacancies on either source.

Counting rules per date D (neither is truth):
  active_created_utc_day     job rows with is_active true and status active (or no status) whose created_at is in
                             [UTC midnight of D, next UTC midnight), capped at --now (the route-brief rule)
  retained_canonical_tz_day  canonical_vacancy rows of any status whose discovered_at is in the --tz-offset day D,
                             capped at --now (closest to the retained-today helper, which uses created_at in IST)
A window is insufficient_evidence (never zero) when it starts after --now or holds no job row or observation at all.
A source is insufficient_evidence when it has no #973 entry or its provider is unsampled.
Provider caveats are carried: Greenhouse/SmartRecruiters provider-proven totals; Ashby/Lever single_response_source;
Workable/Recruitee unsampled.

  python -m scripts.scraper.repeat_inflation_evaluator --stats S.json --jobs J.json --observations O.json \
      --now 2026-12-01T12:00:00Z --tz-offset +05:30 --days 2026-11-30,2026-12-01 --out-dir out/
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from scripts.scraper import offline_fetch_evidence as ofe

CONTRACT_VERSION = "repeat-inflation-dry-run-v1"
STATUS = "DRY_RUN_ONLY"
EVIDENCE_BASIS = "fixture-derived; not production evidence"
STATS_CONTRACT = "fetch-stats-offline-v1"
JOBS_CONTRACT = "repeat-inflation-job-rows-v1"
OBS_CONTRACT = "repeat-inflation-observations-v1"
CATEGORIES = ("fetch", "source_id", "canonical_vacancy", "update", "repost", "arrival")
NEGATIVE_CONTROL = {"liveCounts": False, "productionCounts": False, "dbConnection": False, "statsRouteChange": False,
                    "applied": False, "productionEvidence": False}
ONE_DAY = ofe._iso("a", "2000-01-02T00:00:00Z") - ofe._iso("b", "2000-01-01T00:00:00Z")  # a timedelta without importing datetime


def _offset(tz: str) -> str:
    ok = isinstance(tz, str) and len(tz) == 6 and tz[0] in "+-" and tz[3] == ":" and tz[1:3].isdigit() and tz[4:].isdigit()
    if not ok or int(tz[1:3]) > 14 or int(tz[4:]) > 59:
        raise ValueError(f"tz-offset must look like +05:30, got {tz!r}")
    return tz


def _date(d: str) -> str:
    ok = isinstance(d, str) and len(d) == 10 and d[4] == d[7] == "-" and (d[:4] + d[5:7] + d[8:]).isdigit()
    if not ok:
        raise ValueError(f"day must be YYYY-MM-DD, got {d!r}")
    return d


def check(doc: Any, name: str, contract: str, status: str | None = None) -> dict[str, Any]:
    if not isinstance(doc, dict) or doc.get("contractVersion") != contract:
        raise ValueError(f"{name}: contractVersion must be {contract!r}")
    if status and doc.get("status") != status:
        raise ValueError(f"{name}: status must be {status!r}")
    if doc.get("productionEvidence") not in (None, False) or doc.get("livePersistence") not in (None, False):
        raise ValueError(f"{name}: live-looking input refused")
    return doc


def provider_caveat(provider: str) -> str:
    spec = ofe.PROVIDERS.get(provider) or {}
    if spec.get("single_response"):
        return "single_response_source: completeness unverifiable"
    if spec.get("unsampled") or not spec:
        return "unsampled: unknown until supplied exports exist"
    return "provider_proven_total"


def classify(stats: dict[str, Any], jobs: list[dict[str, Any]], obs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for key, s in sorted(stats["sources"].items()):
        out.append({"category": "fetch", "rowRef": f"stats.sources[{key!r}]", "sourceId": key.lower(),
                    "reason": f"#973 board entry with {s['fetchCount']} fetches", "evidence": {"fetchCount": s["fetchCount"]}})
    for r in jobs:
        for f in ("id", "source", "source_id", "source_job_id", "created_at"):
            if r.get(f) in (None, ""):
                raise ValueError(f"jobs: row {r.get('id')!r} is missing {f}")
    ordered = sorted(jobs, key=lambda r: (ofe._iso("created_at", r["created_at"]), str(r["id"])))
    first_by_hash: dict[str, dict[str, Any]] = {}
    for r in ordered:
        h, sid = r.get("dedupe_hash"), str(r["source_id"]).lower()
        ev = {k: r.get(k) for k in ("id", "source", "source_id", "source_job_id", "dedupe_hash", "created_at", "discovered_at", "is_active", "status")}
        if not h:
            cat, why = "source_id", "no dedupe_hash: identity with no canonical vacancy"
        elif h not in first_by_hash:
            first_by_hash[h] = r
            cat, why = "canonical_vacancy", f"first row of {h}"
        elif any(x.get("dedupe_hash") == h and str(x["source_id"]).lower() == sid and _before(x, r) for x in jobs):
            cat, why = "repost", f"{h} already on {sid}; new source_job_id {r['source_job_id']}"  # rule: repost
        else:
            cat, why = "arrival", f"{h} first seen on {first_by_hash[h]['source_id']}; repeat on {sid}"
        out.append({"category": cat, "rowRef": f"jobs[{r['id']!r}]", "sourceId": sid, "reason": why, "evidence": ev})
    known = {(str(r["source_id"]).lower(), str(r["source_job_id"])): r for r in jobs}
    for i, o in enumerate(obs):
        ident = (str(o.get("source_id") or "").lower(), str(o.get("source_job_id")))
        if not o.get("seen_at") or ":" not in ident[0]:
            raise ValueError(f"observations: row {i} needs source_id '<provider>:<token>', source_job_id and seen_at")
        r = known.get(ident)
        ev = {k: o.get(k) for k in ("source_id", "source_job_id", "seen_at")}
        if r is not None and ofe._iso("created_at", r["created_at"]) <= ofe._iso("seen_at", o["seen_at"]):
            cat, why = "update", f"re-sighting of job row {r['id']!r}"
        elif r is not None:
            raise ValueError(f"observations: row {i} is seen before its job row {r['id']!r} was created")
        else:
            cat, why = "source_id", "re-sighting of an identity with no job row"
        out.append({"category": cat, "rowRef": f"observations[{i}]", "sourceId": ident[0], "reason": why, "evidence": ev})
    return out


def _before(x: dict[str, Any], r: dict[str, Any]) -> bool:
    return (ofe._iso("c", x["created_at"]), str(x["id"])) < (ofe._iso("c", r["created_at"]), str(r["id"]))


def inflation(rows: list[dict[str, Any]]) -> dict[str, Any]:
    arrivals = [r for r in rows if r["category"] in ("canonical_vacancy", "arrival")]
    vac_sources: dict[str, set[str]] = {}
    for r in arrivals:
        vac_sources.setdefault(r["evidence"]["dedupe_hash"], set()).add(r["sourceId"])
    vacancies = len(vac_sources)
    by_source: dict[str, list[dict[str, Any]]] = {}
    for r in arrivals:
        by_source.setdefault(r["sourceId"], []).append(r)
    pairs = {}
    srcs = sorted(by_source)
    for i, a in enumerate(srcs):
        for b in srcs[i + 1:]:
            va = {r["evidence"]["dedupe_hash"] for r in by_source[a]}
            vb = {r["evidence"]["dedupe_hash"] for r in by_source[b]}
            if va & vb:
                n = len(by_source[a]) + len(by_source[b])
                pairs[f"{a}|{b}"] = {"sharedVacancies": len(va & vb), "distinctVacancies": len(va | vb), "arrivals": n,
                                     "inflationFactor": round(n / len(va | vb), 4)}
    return {"vacancies": vacancies, "arrivals": len(arrivals),
            "overallInflationFactor": round(len(arrivals) / vacancies, 4) if vacancies else None,
            "perVacancyArrivals": {h: len(s) for h, s in sorted(vac_sources.items())}, "perSourcePair": pairs}


def counting_rules(rows: list[dict[str, Any]], jobs: list[dict[str, Any]], obs: list[dict[str, Any]], now: str, tz: str,
                   days: list[str]) -> list[dict[str, Any]]:
    now_dt = ofe._iso("now", now)
    instants = [ofe._iso("t", j["created_at"]) for j in jobs] + [ofe._iso("t", o["seen_at"]) for o in obs]
    canon = [r["evidence"] for r in rows if r["category"] == "canonical_vacancy"]
    out = []
    for d in days:
        res = {"day": d, "tzOffset": tz}
        for rule, start in (("active_created_utc_day", ofe._iso("d", f"{d}T00:00:00+00:00")),
                            ("retained_canonical_tz_day", ofe._iso("d", f"{d}T00:00:00{tz}"))):
            end = min(start + ONE_DAY, now_dt)
            if start >= now_dt or not any(start <= t < end for t in instants):
                res[rule] = {"status": "insufficient_evidence", "count": None, "window": [start.isoformat(), end.isoformat()]}
                continue
            if rule == "active_created_utc_day":
                hits = [j["id"] for j in jobs if j.get("is_active") is True and j.get("status") in (None, "active")
                        and start <= ofe._iso("created_at", j["created_at"]) < end]
            else:
                hits = [c["id"] for c in canon if c.get("discovered_at") and start <= ofe._iso("discovered_at", c["discovered_at"]) < end]
            res[rule] = {"status": "counted", "count": len(hits), "rowIds": sorted(map(str, hits)),
                         "window": [start.isoformat(), end.isoformat()]}
        a, b = res["active_created_utc_day"]["count"], res["retained_canonical_tz_day"]["count"]
        res["discrepancy"] = None if a is None or b is None else a - b
        res["note"] = "two counting rules over the same fixture rows; neither is the truth"
        out.append(res)
    return out


def sources_summary(stats: dict[str, Any], rows: list[dict[str, Any]]) -> dict[str, Any]:
    sids = sorted({r["sourceId"] for r in rows})
    present = {k.lower() for k in stats["sources"]}
    out = {}
    for sid in sids:
        provider = sid.split(":", 1)[0]
        caveat = provider_caveat(provider)
        counts = {c: sum(1 for r in rows if r["sourceId"] == sid and r["category"] == c) for c in CATEGORIES}
        status = "insufficient_evidence" if sid not in present or caveat.startswith("unsampled") else "measured"
        out[sid] = {"provider": provider, "caveat": caveat, "evidenceStatus": status, "categoryCounts": counts}
    return out


def evaluate(stats, jobs_doc, obs_doc, now: str, tz: str, days: list[str]) -> dict[str, Any]:
    """Pure. Same inputs + clock + offset + days -> identical bundle."""
    check(stats, "stats", STATS_CONTRACT, "OFFLINE_ONLY")
    check(jobs_doc, "jobs", JOBS_CONTRACT)
    check(obs_doc, "observations", OBS_CONTRACT)
    tz, days = _offset(tz), [_date(d) for d in days]
    ofe._iso("now", now)
    jobs, obs = jobs_doc.get("rows") or [], obs_doc.get("rows") or []
    rows = classify(stats, jobs, obs)
    counts = {c: sum(1 for r in rows if r["category"] == c) for c in CATEGORIES}
    return {"contractVersion": CONTRACT_VERSION, "status": STATUS, "mode": "dry_run", "now": now, "tzOffset": tz, "days": days,
            "evidenceBasis": EVIDENCE_BASIS, **NEGATIVE_CONTROL,
            "inputs": {"stats": STATS_CONTRACT, "jobs": JOBS_CONTRACT, "observations": OBS_CONTRACT},
            "rows": rows, "categoryCounts": counts, "inflation": inflation(rows),
            "countingRules": counting_rules(rows, jobs, obs, now, tz, days), "sources": sources_summary(stats, rows),
            "ownerGated": ["which counting rule public stats adopts", "measurement on real data", "any stats route change"]}


def summarize(b: dict[str, Any]) -> str:
    i = b["inflation"]
    lines = [f"# Repeat inflation and arrivals ({b['status']}, {b['contractVersion']})", "",
             f"Clock {b['now']}, offset {b['tzOffset']}. All numbers are {b['evidenceBasis']}. Neither counting rule is the truth.", "",
             "Categories: " + ", ".join(f"{c} {n}" for c, n in b["categoryCounts"].items()),
             f"Vacancies {i['vacancies']}, arrivals {i['arrivals']}, overall inflation {i['overallInflationFactor']}.", "",
             "| day | active_created_utc_day | retained_canonical_tz_day | discrepancy |", "|---|---|---|---|"]
    for d in b["countingRules"]:
        cell = lambda r: r["count"] if r["status"] == "counted" else r["status"]  # noqa: E731
        lines.append(f"| {d['day']} | {cell(d['active_created_utc_day'])} | {cell(d['retained_canonical_tz_day'])} | {d['discrepancy']} |")
    lines += ["", "| source pair | shared | distinct | arrivals | inflation |", "|---|---|---|---|---|"]
    lines += [f"| {k} | {p['sharedVacancies']} | {p['distinctVacancies']} | {p['arrivals']} | {p['inflationFactor']} |" for k, p in i["perSourcePair"].items()]
    lines += ["", "Owner-gated, not claimed here: " + ", ".join(b["ownerGated"]) + "."]
    return "\n".join(lines) + "\n"


def run(paths: dict[str, Path], now: str, tz: str, days: list[str], out_dir: Path) -> dict[str, Any]:
    """Writes exactly repeat_inflation.json and repeat_inflation_summary.md into out_dir and nothing else."""
    d = {k: json.loads(Path(p).read_text(encoding="utf-8")) for k, p in paths.items()}
    bundle = evaluate(d["stats"], d["jobs"], d["observations"], now, tz, days)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "repeat_inflation.json").write_bytes((json.dumps(bundle, sort_keys=True, indent=2) + "\n").encode("utf-8"))
    (out_dir / "repeat_inflation_summary.md").write_bytes(summarize(bundle).encode("utf-8"))
    return bundle


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) repeat-inflation and arrivals evaluator for row 39.")
    for name in ("stats", "jobs", "observations"):
        ap.add_argument(f"--{name}", required=True, type=Path)
    ap.add_argument("--now", required=True, help="fixture clock, ISO timestamp")
    ap.add_argument("--tz-offset", required=True, help="fixed UTC offset such as +05:30")
    ap.add_argument("--days", required=True, help="comma-separated YYYY-MM-DD dates")
    ap.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    b = run({"stats": a.stats, "jobs": a.jobs, "observations": a.observations}, a.now, a.tz_offset,
            [d.strip() for d in a.days.split(",") if d.strip()], a.out_dir)
    sys.stdout.write(summarize(b))
    return 0


if __name__ == "__main__":
    sys.exit(main())
