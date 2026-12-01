"""Row 81 offline planner, DRY RUN ONLY: per-source conditional-GET eligibility and an adaptive-interval recommendation.

Unlike the #977 simulator (what fixed cadences would do), this planner emits one recommendation per source from
supplied evidence. Inputs (all supplied files, each versioned; anything else is refused):
  --capabilities  conditional-cadence-capabilities-v1   per provider: supported | unsupported | unknown (+ sourceNote)
  --stats         #973 fetch-stats-offline-v1, status OFFLINE_ONLY
  --health        #981 source-health-dry-run-v2, status DRY_RUN_ONLY
  --policy        conditional-cadence-policy-v1, status PROPOSAL (bounds, streak rules, cooldown, current intervals)
  --now           fixture clock; the only clock (the wall clock is never read)

Eligibility: supported -> eligible; unsupported -> unsupported; unknown, or a provider missing from the fixture ->
  unknown. Unknown is never eligible. Nothing is probed; only the fixture says.

Recommendation (first match wins; actions decrease_interval | hold | increase_interval | pause_with_reason):
  1. source missing from #973 or #981, or fetchCount < minFetchHistory  -> hold, evidenceStatus insufficient_evidence
  2. #981 single_response_unverifiable                                  -> hold, evidenceStatus unverifiable_completeness
  3. #981 unknown                                                       -> hold, evidenceStatus insufficient_evidence
  4. a #973 data-quality warning names the source                        -> hold
  5. completeCount 0 and incompleteCount >= pauseAfterFailures            -> pause_with_reason
  6. currentCompleteStreak 0 and incompleteCount >= failuresForIncrease,
     or empty runs (completenessReasons.empty_without_reported_total) >= emptyRunsForIncrease -> increase_interval
  7. #981 latestReason is not a complete reason and latestFetchAt is within cooldownMinutesAfterFailure -> hold
  8. #981 healthy, currentCompleteStreak >= cleanStreakForDecrease and the last complete fetch is at most
     maxLastCompleteAgeForDecreaseMinutes old                           -> decrease_interval
  9. otherwise                                                          -> hold
  increase multiplies and decrease divides the current interval by stepFactor, then clamps to
  [minIntervalMinutes, maxIntervalMinutes]; a clamp that leaves the interval as it is becomes hold. A current interval
  outside the bounds is held, never corrected. A source with no current interval in the policy is an error.
  #973 exposes counts, not a trailing failure streak, so rule 6 reads "incomplete fetches in the bundle window while
  the current complete streak is 0".

Owner-gated and NOT claimed here: turning conditional GET on, real schedule changes, workflow edits and live
verification. No apply path, network, database client, header or HTTP code, and no caller in any run path.

  python -m scripts.scraper.conditional_cadence_planner --capabilities C.json --stats S.json --health H.json \
      --policy P.json --now 2026-12-01T06:00:00Z --out-dir out/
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

CONTRACT_VERSION = "conditional-cadence-dry-run-v1"
STATUS = "DRY_RUN_ONLY"
EVIDENCE_BASIS = "fixture-derived; not production evidence"
CONTRACTS = {"capabilities": ("conditional-cadence-capabilities-v1", None),
             "stats": ("fetch-stats-offline-v1", "OFFLINE_ONLY"),
             "health": ("source-health-dry-run-v2", "DRY_RUN_ONLY"),
             "policy": ("conditional-cadence-policy-v1", "PROPOSAL")}
LIVE_FLAGS = ("productionEvidence", "livePersistence", "liveSourceHealth", "liveBaseline", "liveFetch")
CAPABILITIES = ("supported", "unsupported", "unknown")
ELIGIBILITY = {"supported": "eligible", "unsupported": "unsupported", "unknown": "unknown"}
POLICY_INTS = ("minIntervalMinutes", "maxIntervalMinutes", "stepFactor", "minFetchHistory", "cleanStreakForDecrease",
               "failuresForIncrease", "emptyRunsForIncrease", "pauseAfterFailures", "cooldownMinutesAfterFailure",
               "maxLastCompleteAgeForDecreaseMinutes")
COMPLETE_REASONS = ("all_pages_ok_total_matches", "single_response_source")
NEGATIVE_CONTROL = {"liveFetch": False, "conditionalGetSent": False, "scheduleChanged": False, "workflowEdited": False,
                    "applied": False, "productionEvidence": False}


def check_input(name: str, doc: Any) -> dict[str, Any]:
    want, status = CONTRACTS[name]
    if not isinstance(doc, dict) or doc.get("contractVersion") != want:
        raise ValueError(f"{name}: contractVersion must be {want!r}")
    if status and doc.get("status") != status:
        raise ValueError(f"{name}: status must be {status!r}")
    live = [f for f in LIVE_FLAGS if doc.get(f) not in (None, False)]
    if live:
        raise ValueError(f"{name}: live-looking input refused ({', '.join(live)})")
    return doc


def check_capabilities(c: dict[str, Any]) -> dict[str, Any]:
    check_input("capabilities", c)
    providers = c.get("providers")
    if not isinstance(providers, dict):
        raise ValueError("capabilities: providers must be an object")
    for p, e in providers.items():
        cap = (e or {}).get("conditionalGet")
        if cap not in CAPABILITIES:
            raise ValueError(f"capabilities: {p} conditionalGet must be one of {CAPABILITIES}, got {cap!r}")
        if cap != "unknown" and not str(e.get("sourceNote") or "").strip():
            raise ValueError(f"capabilities: {p} {cap} needs a sourceNote")
    return c


def check_policy(p: dict[str, Any]) -> dict[str, Any]:
    check_input("policy", p)
    for k in POLICY_INTS:
        v = p.get(k)
        if not isinstance(v, int) or isinstance(v, bool) or v < (0 if k == "cooldownMinutesAfterFailure" else 1):
            raise ValueError(f"policy: {k} must be a positive integer")
    if p["minIntervalMinutes"] > p["maxIntervalMinutes"] or p["stepFactor"] < 2:
        raise ValueError("policy: need minIntervalMinutes <= maxIntervalMinutes and stepFactor >= 2")
    cur = p.get("currentIntervals")
    if not isinstance(cur, dict) or not all(isinstance(v, int) and not isinstance(v, bool) and v > 0 for v in cur.values()):
        raise ValueError("policy: currentIntervals must map source -> positive integer minutes")
    return p


def eligibility(provider: str, caps: dict[str, Any]) -> dict[str, Any]:
    e = caps["providers"].get(provider)
    cap = e["conditionalGet"] if e else "unknown"
    return {"conditionalGet": cap, "eligibility": ELIGIBILITY[cap], "declared": e is not None,
            "sourceNote": e.get("sourceNote") if e else None}


def _evidence(key: str, s: dict[str, Any] | None, h: dict[str, Any] | None, warnings: list[dict[str, Any]]) -> dict[str, Any]:
    stats_fields = ("fetchCount", "completeCount", "incompleteCount", "currentCompleteStreak", "completenessReasons", "lastCompleteFetch")
    health_fields = ("state", "reason", "lastCompleteFetchAt", "latestFetchAt", "latestReason")
    return {"stats": None if s is None else {"path": f"stats.sources[{key!r}]", **{f: s.get(f) for f in stats_fields}},
            "health": None if h is None else {"path": f"health.sources[{key!r}]", **{f: h.get(f) for f in health_fields}},
            "dataQualityWarnings": [{"path": "stats.dataQualityWarnings", **w} for w in warnings]}


def recommend(key: str, s, h, warnings, current: int, p: dict[str, Any], now_dt) -> dict[str, Any]:
    lo, hi, step = p["minIntervalMinutes"], p["maxIntervalMinutes"], p["stepFactor"]
    out = {"action": "hold", "evidenceStatus": "sufficient", "recommendedIntervalMinutes": current}

    def done(reason: str, **kw: Any) -> dict[str, Any]:
        return {**out, **kw, "reason": reason}

    if s is None or h is None:
        return done(f"no {'#973 stats' if s is None else '#981 health'} entry for this source", evidenceStatus="insufficient_evidence")
    if s["fetchCount"] < p["minFetchHistory"]:
        return done(f"{s['fetchCount']} fetches < minFetchHistory {p['minFetchHistory']}", evidenceStatus="insufficient_evidence")
    if h["state"] == "single_response_unverifiable":
        return done("completeness cannot be proven for a single-response source; interval not judged",
                    evidenceStatus="unverifiable_completeness")
    if h["state"] == "unknown":
        return done(f"#981 state unknown ({h['reason']})", evidenceStatus="insufficient_evidence")
    if warnings:
        return done("data-quality warning on this source: " + ", ".join(sorted({w["kind"] for w in warnings})))
    if not lo <= current <= hi:
        return done(f"current interval {current} min is outside [{lo}, {hi}]; owner sets it first")
    empty = s["completenessReasons"].get("empty_without_reported_total", 0)
    if s["completeCount"] == 0 and s["incompleteCount"] >= p["pauseAfterFailures"]:  # rule: pause
        return done(f"no complete fetch in {s['incompleteCount']} attempts (>= pauseAfterFailures {p['pauseAfterFailures']}); "
                    "owner review before more fetches", action="pause_with_reason")
    failing = s["currentCompleteStreak"] == 0 and s["incompleteCount"] >= p["failuresForIncrease"]  # rule: failure streak
    emptying = empty >= p["emptyRunsForIncrease"]  # rule: empty runs
    if failing or emptying:
        target = min(hi, current * step)
        why = (f"current complete streak 0 with {s['incompleteCount']} incomplete fetches (>= failuresForIncrease "
               f"{p['failuresForIncrease']})" if failing else f"{empty} empty runs (>= emptyRunsForIncrease {p['emptyRunsForIncrease']})")
        if target == current:
            return done(f"would increase but already at maxIntervalMinutes {hi}: {why}")
        return done(why, action="increase_interval", recommendedIntervalMinutes=target)
    latest_at, latest_reason = h.get("latestFetchAt"), h.get("latestReason")
    if latest_at and latest_reason not in COMPLETE_REASONS:
        since = (now_dt - ofe._iso("latestFetchAt", latest_at)).total_seconds() / 60
        if 0 <= since < p["cooldownMinutesAfterFailure"]:  # rule: cooldown
            return done(f"latest fetch {latest_reason} {since:.0f} min ago, inside cooldownMinutesAfterFailure "
                        f"{p['cooldownMinutesAfterFailure']}")
    last = (s.get("lastCompleteFetch") or {}).get("finishedAt")
    age = None if not last else (now_dt - ofe._iso("finishedAt", last)).total_seconds() / 60
    clean = s["currentCompleteStreak"] >= p["cleanStreakForDecrease"]  # rule: clean streak
    fresh = age is not None and 0 <= age <= p["maxLastCompleteAgeForDecreaseMinutes"]  # rule: fresh complete fetch
    if h["state"] == "healthy" and clean and fresh:
        target = max(lo, current // step)
        why = f"complete streak {s['currentCompleteStreak']} (>= cleanStreakForDecrease {p['cleanStreakForDecrease']}), last complete {age:.0f} min ago"
        if target == current:
            return done(f"would decrease but already at minIntervalMinutes {lo}: {why}")
        return done(why, action="decrease_interval", recommendedIntervalMinutes=target)
    if h["state"] == "healthy" and clean:
        return done(f"complete streak {s['currentCompleteStreak']} but last complete fetch {age:.0f} min old "
                    f"(> {p['maxLastCompleteAgeForDecreaseMinutes']})" if age is not None else "no last complete fetch time")
    return done(f"no rule matched: #981 {h['state']}, complete streak {s['currentCompleteStreak']}, "
                f"{s['incompleteCount']} incomplete, {empty} empty runs")


def plan(caps, stats, health, policy, now: str) -> dict[str, Any]:
    """Pure. Same inputs + now -> identical bundle."""
    check_capabilities(caps)
    check_input("stats", stats)
    check_input("health", health)
    check_policy(policy)
    now_dt = ofe._iso("now", now)
    keys = sorted({k.lower() for k in stats["sources"]} | {k.lower() for k in health["sources"]})
    missing = [k for k in keys if k not in {c.lower() for c in policy["currentIntervals"]}]
    if missing:
        raise ValueError(f"policy: no current interval for {', '.join(missing)} (never defaulted)")
    cur = {k.lower(): v for k, v in policy["currentIntervals"].items()}
    st = {k.lower(): v for k, v in stats["sources"].items()}
    he = {k.lower(): v for k, v in health["sources"].items()}
    sources = {}
    for key in keys:
        warns = [w for w in stats.get("dataQualityWarnings") or [] if str(w.get("source") or "").lower() == key]
        rec = recommend(key, st.get(key), he.get(key), warns, cur[key], policy, now_dt)
        sources[key] = {"source": key.split(":", 1)[0], "board": key.split(":", 1)[1],
                        "currentIntervalMinutes": cur[key], **rec,
                        "conditionalGet": eligibility(key.split(":", 1)[0], caps),
                        "evidence": _evidence(key, st.get(key), he.get(key), warns), "status": "PROPOSAL"}
    counts = {a: sum(1 for s in sources.values() if s["action"] == a)
              for a in ("decrease_interval", "hold", "increase_interval", "pause_with_reason")}
    return {"contractVersion": CONTRACT_VERSION, "status": STATUS, "mode": "dry_run", "now": now,
            "evidenceBasis": EVIDENCE_BASIS, **NEGATIVE_CONTROL,
            "inputs": {n: c[0] for n, c in CONTRACTS.items()},
            "policy": {k: policy[k] for k in POLICY_INTS}, "sources": sources, "actionCounts": counts,
            "ownerGated": ["turning conditional GET on", "real schedule changes", "workflow edits", "live verification"]}


def summarize(b: dict[str, Any]) -> str:
    lines = [f"# Conditional fetch and cadence plan ({b['status']}, {b['contractVersion']})", "",
             f"Clock: {b['now']}. All numbers are {b['evidenceBasis']}. Every row is a proposal for owner review;",
             "no schedule or request exists from it.", "",
             "| source | action | current (min) | recommended (min) | evidence | conditional GET | reason |",
             "|---|---|---|---|---|---|---|"]
    lines += [f"| {k} | {s['action']} | {s['currentIntervalMinutes']} | {s['recommendedIntervalMinutes']} | {s['evidenceStatus']} | "
              f"{s['conditionalGet']['eligibility']} | {s['reason']} |" for k, s in b["sources"].items()]
    lines += ["", "Owner-gated, not claimed here: " + ", ".join(b["ownerGated"]) + "."]
    return "\n".join(lines) + "\n"


def run(paths: dict[str, Path], now: str, out_dir: Path) -> dict[str, Any]:
    """Writes exactly conditional_cadence_plan.json and conditional_cadence_summary.md into out_dir and nothing else."""
    d = {k: json.loads(Path(p).read_text(encoding="utf-8")) for k, p in paths.items()}
    bundle = plan(d["capabilities"], d["stats"], d["health"], d["policy"], now)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "conditional_cadence_plan.json").write_bytes((json.dumps(bundle, sort_keys=True, indent=2) + "\n").encode("utf-8"))
    (out_dir / "conditional_cadence_summary.md").write_bytes(summarize(bundle).encode("utf-8"))
    return bundle


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) conditional-GET eligibility and adaptive-interval planner.")
    for name in CONTRACTS:
        ap.add_argument(f"--{name}", required=True, type=Path)
    ap.add_argument("--now", required=True, help="fixture clock, ISO timestamp; the only clock used")
    ap.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    sys.stdout.write(summarize(run({n: getattr(a, n) for n in CONTRACTS}, a.now, a.out_dir)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
