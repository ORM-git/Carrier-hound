"""Row 81 prerequisite, OFFLINE ONLY: per-source fetch statistics over #970-style emitted evidence, plus an echo of a
supplied provider capability registry. Dry run is the only mode: it reads a directory of emitted run folders and a
registry file, writes two files under --out-dir, and has no apply path, network, database client or caller in any run
path. Every number is fixture-derived. A bundle is never live persistence, scheduling input, expiry input, a cadence
recommendation or owner approval.

Input layout: every folder under --evidence-dir that holds a job_fetch_evidence.jsonl is one run (one #970 emit),
read in sorted folder-name order; seen_events.jsonl and job_seen_set_summaries.jsonl beside it are read too.

  python -m scripts.scraper.fetch_stats_aggregator --evidence-dir runs/ --now 2026-12-01T06:00:00Z --out-dir out/
"""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from scripts.scraper import offline_fetch_evidence as ofe

CONTRACT_VERSION = "fetch-stats-offline-v1"
STATUS = "OFFLINE_ONLY"
EVIDENCE_BASIS = "fixture-derived; not production evidence"
DEFAULT_CAPABILITIES = Path(__file__).resolve().parent / "fixtures" / "fetch_stats" / "provider_capabilities.json"
CAPABILITY_VALUES = ("etag", "last_modified", "none", "unknown")
NEVER = "never send conditional headers"
HEADER_POLICY = {"etag": "If-None-Match may be sent (no sender exists here)",
                 "last_modified": "If-Modified-Since may be sent (no sender exists here)",
                 "none": NEVER, "unknown": NEVER}
NEGATIVE_CONTROL = {"livePersistence": False, "schedulingInput": False, "expiryInput": False,
                    "cadenceRecommendation": False, "approvalEvidence": False, "productionEvidence": False}
BYTES_UNAVAILABLE = {"available": False, "reason": "the #970 fetch-evidence payload carries no byte counts"}


def _jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


_iso = ofe._iso


def load_runs(root: Path) -> list[dict[str, Any]]:
    runs = []
    for ev_path in sorted(Path(root).rglob("job_fetch_evidence.jsonl"), key=lambda p: p.parent.relative_to(root).as_posix()):
        d = ev_path.parent
        runs.append({"run": d.relative_to(root).as_posix(), "evidence": _jsonl(ev_path),
                     "seen": _jsonl(d / "seen_events.jsonl"), "summaries": _jsonl(d / "job_seen_set_summaries.jsonl"),
                     "missingFiles": [n for n in ("seen_events.jsonl", "job_seen_set_summaries.jsonl") if not (d / n).exists()]})
    if not runs:
        raise ValueError(f"no job_fetch_evidence.jsonl under {root}")
    return runs


def load_capabilities(path: Path) -> dict[str, Any]:
    """Validates a supplied registry. Support other than unknown must cite a source note, or the file is refused."""
    doc = json.loads(Path(path).read_text(encoding="utf-8"))
    version, providers = doc.get("registryVersion"), doc.get("providers")
    if not isinstance(version, str) or not version or not isinstance(providers, dict):
        raise ValueError("capability registry needs registryVersion (string) and providers (object)")
    for name, entry in providers.items():
        cap = (entry or {}).get("conditionalGet")
        if cap not in CAPABILITY_VALUES:
            raise ValueError(f"{name}: conditionalGet must be one of {CAPABILITY_VALUES}, got {cap!r}")
        if cap != "unknown" and not str(entry.get("sourceNote") or "").strip():
            raise ValueError(f"{name}: conditionalGet {cap!r} needs a sourceNote")
    return doc


def capability_echo(registry: dict[str, Any], seen_providers: set[str]) -> dict[str, Any]:
    supplied = registry["providers"]
    out = {}
    for name in sorted(set(supplied) | set(ofe.PROVIDERS) | seen_providers):
        entry = supplied.get(name)
        cap = entry["conditionalGet"] if entry else "unknown"
        out[name] = {"conditionalGet": cap, "conditionalHeaders": HEADER_POLICY[cap],
                     "sourceNote": entry.get("sourceNote") if entry else None,
                     "declared": entry is not None}
    return {"registryVersion": registry["registryVersion"], "providers": out}


def _window(row: dict[str, Any]) -> str:
    return f"{row['startedAt']}..{row['finishedAt']}"


def _num_stats(values: list[float]) -> dict[str, Any]:
    if not values:
        return {"count": 0, "min": None, "max": None, "mean": None, "latest": None}
    return {"count": len(values), "min": min(values), "max": max(values),
            "mean": round(sum(values) / len(values), 3), "latest": values[-1]}


def aggregate(runs: list[dict[str, Any]], now: str, registry: dict[str, Any], registry_name: str) -> dict[str, Any]:
    """Pure. Same runs + registry + now -> byte-identical bundle."""
    now_dt = _iso("now", now)
    warnings: list[dict[str, Any]] = []

    def warn(kind: str, source: str | None, run: str | None, window: str | None, detail: str) -> None:
        warnings.append({"kind": kind, "source": source, "run": run, "window": window, "detail": detail})

    # 1. Index each run: fetches per canonical source (#971's '<provider>:<token>' lowercased), seen counts per fetchRef.
    per_run: list[dict[str, list[dict[str, Any]]]] = []
    for r in runs:
        for name in r["missingFiles"]:
            warn("missing_file", None, r["run"], None, f"{name} absent; seen counts for this run are unverified")
        seen_by_ref = Counter(s["provisional"]["fetchRef"] for s in r["seen"])
        summary_by_ref = {s["provisional"]["fetchRef"]: s for s in r["summaries"]}
        refs, fetches = set(), {}
        for row in r["evidence"]:
            p, prov = row.get("payload") or {}, row.get("provisional") or {}
            source, board = str(p.get("source") or "").lower(), str(p.get("board") or "")
            if source not in ofe.PROVIDERS or not board or any(c in board for c in ":/ \t"):
                warn("invalid_identity", None, r["run"], None, f"evidence row skipped: source={p.get('source')!r} board={p.get('board')!r}")
                continue
            key, ref = f"{source}:{board.lower()}", prov.get("fetchRef")
            refs.add(ref)
            reason = (p.get("completeness") or {}).get("reason")
            # Row 80's gate: only a provider-proven total is complete. single_response_source never qualifies.
            complete = bool((p.get("completeness") or {}).get("complete")) and reason == ofe.PROVIDER_PROVEN_REASON
            seen = seen_by_ref.get(ref, 0)
            summary = summary_by_ref.get(ref)
            if summary is None:
                warn("summary_missing", key, r["run"], _window(p), f"no seen-set summary for {ref}")
            elif summary["provisional"].get("seenEventsPersisted") != seen:
                warn("seen_count_mismatch", key, r["run"], _window(p),
                     f"{ref}: {seen} seen events vs summary seenEventsPersisted {summary['provisional'].get('seenEventsPersisted')}")
            dur = (_iso("finishedAt", p["finishedAt"]) - _iso("startedAt", p["startedAt"])).total_seconds()
            fetches.setdefault(key, []).append({"run": r["run"], "fetchRef": ref, "startedAt": p["startedAt"],
                                                "finishedAt": p["finishedAt"], "reason": reason, "complete": complete,
                                                "seen": seen, "durationSeconds": dur})
        orphans = sorted({s["provisional"]["fetchRef"] for s in r["seen"]} - refs)
        if orphans:
            warn("orphan_seen_events", None, r["run"], None, f"seen events for unknown fetchRef(s) {','.join(orphans)}")
        per_run.append(fetches)

    # 2. Per source: walk runs in folder order; a missing run, out-of-order or overlapping window is a chain break.
    sources = {}
    for key in sorted({k for f in per_run for k in f}):
        first = next(i for i, f in enumerate(per_run) if key in f)
        seq: list[dict[str, Any] | None] = []  # None marks a break
        prev = None
        for i in range(first, len(runs)):
            if key not in per_run[i]:
                starts = [e["payload"]["startedAt"] for e in runs[i]["evidence"]]
                ends = [e["payload"]["finishedAt"] for e in runs[i]["evidence"]]
                warn("missing_window", key, runs[i]["run"], f"{min(starts)}..{max(ends)}" if starts else None,
                     f"{key} has no fetch in run {runs[i]['run']}; stats are not interpolated across it")
                seq.append(None)
                continue
            for f in per_run[i][key]:
                if prev is not None:
                    w_prev, w = f"{prev['startedAt']}..{prev['finishedAt']}", f"{f['startedAt']}..{f['finishedAt']}"
                    if _iso("startedAt", f["startedAt"]) < _iso("startedAt", prev["startedAt"]):
                        warn("out_of_order_window", key, f["run"], w, f"{key} window {w} starts before previous {w_prev}")
                        seq.append(None)
                    elif _iso("startedAt", f["startedAt"]) < _iso("finishedAt", prev["finishedAt"]) or f["startedAt"] == prev["startedAt"]:
                        warn("overlapping_window", key, f["run"], w, f"{key} window {w} overlaps previous {w_prev}")
                        seq.append(None)
                seq.append(f)
                prev = f
        fetched = [f for f in seq if f is not None]
        complete = [f for f in fetched if f["complete"]]
        streak = 0
        for f in reversed(seq):
            if f is None or not f["complete"]:
                break
            streak += 1
        deltas = [{"from": a["fetchRef"], "to": b["fetchRef"], "delta": b["seen"] - a["seen"]}
                  for a, b in zip(seq, seq[1:]) if a and b and a["complete"] and b["complete"]]
        last_complete = max(complete, key=lambda f: f["finishedAt"], default=None)
        age = None
        if last_complete is not None:
            age = (now_dt - _iso("finishedAt", last_complete["finishedAt"])).total_seconds()
            if age < 0:
                warn("fetch_after_now", key, last_complete["run"], f"{last_complete['startedAt']}..{last_complete['finishedAt']}",
                     f"last complete fetch finishes after the caller clock {now}; age withheld")
                age = None
        sources[key] = {
            "source": key.split(":", 1)[0], "board": key.split(":", 1)[1], "evidenceBasis": EVIDENCE_BASIS,
            "fetchCount": len(fetched), "completeCount": len(complete), "incompleteCount": len(fetched) - len(complete),
            "currentCompleteStreak": streak,
            "completenessReasons": dict(sorted(Counter(f["reason"] for f in fetched).items())),
            "seenCount": {**{k: v for k, v in _num_stats([f["seen"] for f in complete]).items() if k != "mean"},
                          "basis": "provider-proven complete fetches only", "consecutiveCompleteDeltas": deltas},
            "durationSeconds": _num_stats([f["durationSeconds"] for f in fetched]),
            "bytes": BYTES_UNAVAILABLE,
            "lastCompleteFetch": None if last_complete is None else {
                "fetchRef": last_complete["fetchRef"], "finishedAt": last_complete["finishedAt"], "ageSeconds": age},
        }

    warnings.sort(key=lambda w: (w["source"] or "", w["run"] or "", w["kind"], w["detail"]))
    return {"contractVersion": CONTRACT_VERSION, "status": STATUS, "mode": "dry_run", "evidenceBasis": EVIDENCE_BASIS,
            "now": now, "producerContract": ofe.CONTRACT_VERSION, "capabilityRegistryFile": registry_name,
            "runs": [r["run"] for r in runs], **NEGATIVE_CONTROL, "sources": sources, "dataQualityWarnings": warnings,
            "capabilityRegistry": capability_echo(registry, {k.split(":", 1)[0] for k in sources})}


def summarize(bundle: dict[str, Any]) -> str:
    lines = [f"# Fetch stats ({bundle['status']}, {bundle['contractVersion']})", "",
             f"All numbers are {bundle['evidenceBasis']}. Clock: {bundle['now']}. Runs: {len(bundle['runs'])}.",
             "Not scheduling input, expiry input, a cadence recommendation or approval evidence.", "",
             "| source | fetches | complete | incomplete | streak | reasons | seen latest | last complete age (s) |",
             "|---|---|---|---|---|---|---|---|"]
    for key, s in bundle["sources"].items():
        reasons = ", ".join(f"{k}={v}" for k, v in s["completenessReasons"].items())
        age = s["lastCompleteFetch"]["ageSeconds"] if s["lastCompleteFetch"] else None
        lines.append(f"| {key} | {s['fetchCount']} | {s['completeCount']} | {s['incompleteCount']} | "
                     f"{s['currentCompleteStreak']} | {reasons} | {s['seenCount']['latest']} | {age} |")
    lines += ["", f"## Data-quality warnings ({len(bundle['dataQualityWarnings'])})", ""]
    lines += [f"- {w['kind']}: {w['detail']}" + (f" [{w['window']}]" if w["window"] else "") for w in bundle["dataQualityWarnings"]] or ["- none"]
    lines += ["", f"## Conditional-GET capability ({bundle['capabilityRegistry']['registryVersion']})", ""]
    lines += [f"- {n}: {c['conditionalGet']} -> {c['conditionalHeaders']}" for n, c in bundle["capabilityRegistry"]["providers"].items()]
    return "\n".join(lines) + "\n"


def run(evidence_dir: Path, now: str, capabilities: Path, out_dir: Path) -> dict[str, Any]:
    """Writes exactly fetch_stats_bundle.json and fetch_stats_summary.md into out_dir and nothing else."""
    bundle = aggregate(load_runs(evidence_dir), now, load_capabilities(capabilities), Path(capabilities).name)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "fetch_stats_bundle.json").write_bytes((json.dumps(bundle, sort_keys=True, indent=2) + "\n").encode("utf-8"))
    (out_dir / "fetch_stats_summary.md").write_bytes(summarize(bundle).encode("utf-8"))
    return bundle


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) per-source fetch statistics from emitted evidence.")
    ap.add_argument("--evidence-dir", required=True, type=Path)
    ap.add_argument("--now", required=True, help="caller clock, ISO timestamp; the only clock used")
    ap.add_argument("--capabilities", type=Path, default=DEFAULT_CAPABILITIES)
    ap.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    sys.stdout.write(summarize(run(a.evidence_dir, a.now, a.capabilities, a.out_dir)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
