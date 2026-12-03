"""Row 81 (offline half), DRY RUN ONLY: adaptive-cadence PROPOSALS from a #973 fetch-stats bundle, plus per-provider
conditional-GET decision records from the bundle's capability-registry echo. It reads two supplied JSON files and a
caller clock, writes two files under --out-dir, and has no apply path, network, database client, HTTP or header code,
and no caller in any run path. Every proposal needs owner approval. A bundle is never a schedule change, live
persistence, expiry input, production evidence or approval.

  python -m scripts.scraper.cadence_policy_simulator --stats fetch_stats_bundle.json --cadence current_cadence.json \
      --now 2026-12-01T06:00:00Z --out-dir out/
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

CONTRACT_VERSION = "cadence-policy-dry-run-v1"
STATUS = "DRY_RUN_ONLY"
STATS_CONTRACT = "fetch-stats-offline-v1"  # #973
# PROPOSAL constants, not policy. Owner decides the real values.
FLOOR_MINUTES = 60          # never propose fetching more often than hourly
CAP_MINUTES = 1440          # never propose fetching less often than daily
MIN_COMPLETE_HISTORY = 6    # N: complete fetches needed in total AND in the current unbroken streak
STEP_FACTOR = 2             # one proposal halves or doubles the interval, then clamps
CHURN_SHARE = 0.5           # share of recent non-zero seen-count deltas that proposes fetching more often
STALE_INTERVALS = 2         # last complete fetch older than this many current intervals -> hold
BOUNDS = {"status": "PROPOSAL", "floorMinutes": FLOOR_MINUTES, "capMinutes": CAP_MINUTES,
          "minCompleteHistory": MIN_COMPLETE_HISTORY, "stepFactor": STEP_FACTOR, "churnShare": CHURN_SHARE,
          "staleIntervals": STALE_INTERVALS}
SENDS_HEADERS = ("etag", "last_modified")
CAPABILITY_VALUES = SENDS_HEADERS + ("none", "unknown")
NEGATIVE_CONTROL = {"applied": False, "scheduleChange": False, "livePersistence": False, "expiryInput": False,
                    "approvalEvidence": False, "productionEvidence": False}


class CadenceConfigError(ValueError):
    def __init__(self, code: str, detail: str):
        super().__init__(f"{code}: {detail}")
        self.code = code


def load_cadence(doc: dict[str, Any]) -> dict[str, int]:
    sources = doc.get("sources")
    if not isinstance(doc.get("configVersion"), str) or not isinstance(sources, dict):
        raise CadenceConfigError("invalid_cadence_config", "needs configVersion (string) and sources (object)")
    out = {}
    for key, entry in sources.items():
        minutes = (entry or {}).get("intervalMinutes")
        if not isinstance(minutes, int) or isinstance(minutes, bool) or minutes <= 0:
            raise CadenceConfigError("invalid_current_cadence", f"{key}: intervalMinutes must be a positive integer")
        out[key.lower()] = minutes
    return out


def _validate_stats(stats: dict[str, Any]) -> None:
    if stats.get("contractVersion") != STATS_CONTRACT or stats.get("status") != "OFFLINE_ONLY":
        raise ValueError(f"stats bundle must be {STATS_CONTRACT} with status OFFLINE_ONLY")


def _vetoes(key: str, s: dict[str, Any], warnings: list[dict[str, Any]], bundle_warnings: list[dict[str, Any]]) -> list[dict[str, str]]:
    provider, out = s["source"], []
    spec = ofe.PROVIDERS.get(provider)
    if spec is None or spec.get("unsampled") or "total" not in spec and not spec.get("single_response"):
        out.append({"code": "unknown_provider", "detail": f"{provider} has no sampled provider-proven total"})
    if spec and spec.get("single_response") or "single_response_source" in s["completenessReasons"]:
        out.append({"code": "single_response_source", "detail": f"{provider} is a single-response source and never complete"})
    if s["completeCount"] < MIN_COMPLETE_HISTORY:
        out.append({"code": "short_history", "detail": f"{s['completeCount']} complete fetches < N={MIN_COMPLETE_HISTORY}"})
    if s["currentCompleteStreak"] < MIN_COMPLETE_HISTORY:
        out.append({"code": "incomplete_streak", "detail": f"current complete streak {s['currentCompleteStreak']} < N={MIN_COMPLETE_HISTORY}"})
    if warnings:
        out.append({"code": "data_quality_warning", "detail": ", ".join(sorted({w["kind"] for w in warnings}))})
    if bundle_warnings:
        out.append({"code": "bundle_data_quality_warning", "detail": ", ".join(sorted({w["kind"] for w in bundle_warnings}))})
    return out


def propose(key: str, s: dict[str, Any], current: int, now_dt, warnings, bundle_warnings) -> dict[str, Any]:
    deltas = [d["delta"] for d in s["seenCount"]["consecutiveCompleteDeltas"]][-(MIN_COMPLETE_HISTORY - 1):]
    last = s.get("lastCompleteFetch")
    age = None if last is None else (now_dt - ofe._iso("finishedAt", last["finishedAt"])).total_seconds()
    vetoes = _vetoes(key, s, warnings, bundle_warnings)
    if age is not None and age < 0:
        vetoes.append({"code": "evidence_after_now", "detail": f"last complete fetch {last['finishedAt']} is after the caller clock"})
    driving = {"completeCount": s["completeCount"], "currentCompleteStreak": s["currentCompleteStreak"],
               "completenessReasons": s["completenessReasons"], "recentSeenDeltas": deltas,
               "lastCompleteAgeSeconds": age, "dataQualityWarnings": len(warnings)}
    action, proposed, reason = "hold", current, None
    if vetoes:
        reason = "veto: " + ", ".join(v["code"] for v in vetoes)
    elif not FLOOR_MINUTES <= current <= CAP_MINUTES:
        reason = f"current interval {current} min is outside the proposed bounds; owner must set it first"
    elif age > STALE_INTERVALS * current * 60:
        reason = f"last complete fetch is {age:.0f}s old, more than {STALE_INTERVALS} current intervals"
    else:
        churn = sum(1 for d in deltas if d != 0) / len(deltas) if deltas else 0.0
        if not deltas:
            reason = "no consecutive complete deltas to judge stability"
        elif churn == 0:
            action, proposed = "decrease_cadence", min(CAP_MINUTES, current * STEP_FACTOR)
            reason = f"seen count unchanged across the last {len(deltas)} consecutive complete fetches"
        elif churn >= CHURN_SHARE:
            action, proposed = "increase_cadence", max(FLOOR_MINUTES, current // STEP_FACTOR)
            reason = f"seen count changed in {churn:.0%} of the last {len(deltas)} consecutive complete fetches"
        else:
            reason = f"mixed signal: seen count changed in {churn:.0%} of the last {len(deltas)} fetches"
        if action != "hold" and proposed == current:
            action, reason = "hold", f"already at the {'cap' if proposed == CAP_MINUTES else 'floor'}; " + reason
    confidence = "none" if action == "hold" else "high" if s["currentCompleteStreak"] >= 2 * MIN_COMPLETE_HISTORY else "medium"
    return {"source": s["source"], "board": s["board"], "status": "PROPOSAL", "requiresOwnerApproval": True,
            "action": action, "currentIntervalMinutes": current, "proposedIntervalMinutes": proposed,
            "reason": reason, "confidence": confidence, "vetoes": vetoes, "drivingStats": driving}


def conditional_get_records(echo: dict[str, Any]) -> dict[str, Any]:
    out = {}
    for provider, entry in sorted(echo["providers"].items()):
        cap = entry.get("conditionalGet")
        if cap not in CAPABILITY_VALUES:
            raise ValueError(f"{provider}: conditionalGet {cap!r} not in {CAPABILITY_VALUES}")
        # Only a declared, noted etag/last_modified may say yes; unknown and none never do.
        send = cap in SENDS_HEADERS and bool(entry.get("declared")) and bool(str(entry.get("sourceNote") or "").strip())
        out[provider] = {"status": "PROPOSAL", "conditionalGet": cap, "wouldSendConditionalHeaders": send,
                         "sourceNote": entry.get("sourceNote"), "declared": bool(entry.get("declared"))}
    return out


def simulate(stats: dict[str, Any], cadence_doc: dict[str, Any], now: str) -> dict[str, Any]:
    """Pure. Same stats + cadence config + now -> identical bundle."""
    _validate_stats(stats)
    now_dt = ofe._iso("now", now)
    cadence = load_cadence(cadence_doc)
    missing = sorted(k for k in stats["sources"] if k.lower() not in cadence)
    if missing:
        raise CadenceConfigError("missing_current_cadence", ", ".join(missing))
    warns = stats["dataQualityWarnings"]
    bundle_warnings = [w for w in warns if w.get("source") is None]
    proposals = {k: propose(k, s, cadence[k.lower()], now_dt, [w for w in warns if w.get("source") == k], bundle_warnings)
                 for k, s in sorted(stats["sources"].items())}
    return {"contractVersion": CONTRACT_VERSION, "status": STATUS, "mode": "dry_run", "now": now,
            "statsContract": stats["contractVersion"], "statsNow": stats.get("now"),
            "cadenceConfigVersion": cadence_doc["configVersion"], **NEGATIVE_CONTROL, "bounds": BOUNDS,
            "proposals": proposals,
            "vetoed": sorted(k for k, p in proposals.items() if p["vetoes"]),
            "conditionalGet": conditional_get_records(stats["capabilityRegistry"])}


def summarize(b: dict[str, Any]) -> str:
    lines = [f"# Cadence proposals ({b['status']}, {b['contractVersion']})", "",
             f"Clock: {b['now']}. Every row is a PROPOSAL that needs owner approval. Nothing was applied or scheduled.",
             f"Proposed bounds: floor {FLOOR_MINUTES} min, cap {CAP_MINUTES} min, N={MIN_COMPLETE_HISTORY}.", "",
             "| source | action | current (min) | proposed (min) | confidence | reason |", "|---|---|---|---|---|---|"]
    lines += [f"| {k} | {p['action']} | {p['currentIntervalMinutes']} | {p['proposedIntervalMinutes']} | {p['confidence']} | {p['reason']} |"
              for k, p in b["proposals"].items()]
    lines += ["", "## Conditional GET (decision records only; no header or HTTP code exists)", ""]
    lines += [f"- {n}: {c['conditionalGet']} -> would send conditional headers: {str(c['wouldSendConditionalHeaders']).lower()}"
              for n, c in b["conditionalGet"].items()]
    return "\n".join(lines) + "\n"


def run(stats_path: Path, cadence_path: Path, now: str, out_dir: Path) -> dict[str, Any]:
    """Writes exactly cadence_policy_bundle.json and cadence_policy_summary.md into out_dir and nothing else."""
    read = lambda p: json.loads(Path(p).read_text(encoding="utf-8"))  # noqa: E731
    bundle = simulate(read(stats_path), read(cadence_path), now)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "cadence_policy_bundle.json").write_bytes((json.dumps(bundle, sort_keys=True, indent=2) + "\n").encode("utf-8"))
    (out_dir / "cadence_policy_summary.md").write_bytes(summarize(bundle).encode("utf-8"))
    return bundle


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) adaptive-cadence proposals from a #973 stats bundle.")
    ap.add_argument("--stats", required=True, type=Path)
    ap.add_argument("--cadence", required=True, type=Path, help="current interval per source; no defaults")
    ap.add_argument("--now", required=True, help="caller clock, ISO timestamp; the only clock used")
    ap.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    sys.stdout.write(summarize(run(a.stats, a.cadence, a.now, a.out_dir)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
