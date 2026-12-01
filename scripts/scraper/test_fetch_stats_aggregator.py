"""Offline tests for fetch_stats_aggregator. Runs are produced by #970's own emit() from fixtures, so these double as
the producer -> consumer integration check. No network, no DB."""

from __future__ import annotations

import ast
import json
from pathlib import Path

import pytest

from scripts.scraper import fetch_stats_aggregator as fsa
from scripts.scraper import offline_fetch_evidence as ofe

HERE = Path(__file__).resolve().parent
FE = HERE / "fixtures" / "fetch_evidence"
FS = HERE / "fixtures" / "fetch_stats"
NOW = "2026-12-01T06:00:00Z"
COMMON = [FE / "ashby_ok.json", FE / "lever_ok.json", FE / "workable_unsampled.json"]
GH2, GH3, GH_BAD = FE / "gh_complete.json", FS / "inputs" / "gh_complete_3jobs.json", FE / "gh_count_mismatch.json"
SR, SR_ERR = FE / "sr_complete_multipage.json", FE / "sr_page_error.json"
# run folder -> fixtures; one emit per run, one hour apart, one minute long. r03 has no SmartRecruiters fetch.
PLAN = {"r01": [GH2, SR], "r02": [GH3, SR], "r03": [GH_BAD], "r04": [GH3, SR], "r05": [GH2, SR_ERR]}


def emit_runs(root: Path, plan=PLAN, times=None) -> Path:
    for i, (name, fixtures) in enumerate(plan.items()):
        start, end = times[i] if times else (f"2026-12-01T0{i}:00:00Z", f"2026-12-01T0{i}:01:00Z")
        ofe.emit(fixtures + COMMON, root / name, start, end)
    return root


def bundle_for(root: Path, now: str = NOW, caps: Path = fsa.DEFAULT_CAPABILITIES) -> dict:
    return fsa.aggregate(fsa.load_runs(root), now, fsa.load_capabilities(caps), caps.name)


@pytest.fixture()
def bundle(tmp_path):
    return bundle_for(emit_runs(tmp_path))


def test_committed_fixture_runs_match_970_emit(tmp_path):
    emit_runs(tmp_path)
    committed = FS / "runs"
    for name in PLAN:
        for f in ("job_fetch_evidence.jsonl", "seen_events.jsonl", "job_seen_set_summaries.jsonl", "manifest.json"):
            # read_text normalises CRLF, so a Windows autocrlf checkout still compares equal
            assert (committed / name / f).read_text(encoding="utf-8") == (tmp_path / name / f).read_text(encoding="utf-8"), f"{name}/{f} is stale"


def test_1_counts_streaks_reasons(bundle):
    gh, sr = bundle["sources"]["greenhouse:acme"], bundle["sources"]["smartrecruiters:acme"]
    assert (gh["fetchCount"], gh["completeCount"], gh["incompleteCount"], gh["currentCompleteStreak"]) == (5, 4, 1, 2)
    assert gh["completenessReasons"] == {"all_pages_ok_total_matches": 4, "total_mismatch": 1}
    assert (sr["fetchCount"], sr["completeCount"], sr["incompleteCount"], sr["currentCompleteStreak"]) == (4, 3, 1, 0)
    assert sr["completenessReasons"] == {"all_pages_ok_total_matches": 3, "page_error": 1}
    assert bundle["sources"]["workable:acme"]["completenessReasons"] == {"total_unknown": 5}
    assert gh["durationSeconds"] == {"count": 5, "min": 60.0, "max": 60.0, "mean": 60.0, "latest": 60.0}
    assert gh["bytes"]["available"] is False


def test_2_missing_window_warns_and_is_not_interpolated(bundle):
    w = [x for x in bundle["dataQualityWarnings"] if x["kind"] == "missing_window"]
    assert w == [{"kind": "missing_window", "source": "smartrecruiters:acme", "run": "r03",
                  "window": "2026-12-01T02:00:00Z..2026-12-01T02:01:00Z",
                  "detail": "smartrecruiters:acme has no fetch in run r03; stats are not interpolated across it"}]
    sr = bundle["sources"]["smartrecruiters:acme"]
    assert sr["fetchCount"] == 4  # no synthetic r03 fetch
    assert len(sr["seenCount"]["consecutiveCompleteDeltas"]) == 1  # r01->r02 only; r02->r04 spans the hole


def test_3_age_uses_caller_clock_only(tmp_path):
    root = emit_runs(tmp_path)
    a, b = bundle_for(root, "2026-12-01T06:00:00Z"), bundle_for(root, "2026-12-02T06:00:00Z")
    gh, sr = a["sources"]["greenhouse:acme"]["lastCompleteFetch"], a["sources"]["smartrecruiters:acme"]["lastCompleteFetch"]
    assert gh["finishedAt"] == "2026-12-01T04:01:00Z" and gh["ageSeconds"] == 7140.0
    assert sr["finishedAt"] == "2026-12-01T03:01:00Z" and sr["ageSeconds"] == 10740.0
    assert b["sources"]["greenhouse:acme"]["lastCompleteFetch"]["ageSeconds"] == 7140.0 + 86400
    early = bundle_for(root, "2026-12-01T04:00:30Z")
    assert early["sources"]["greenhouse:acme"]["lastCompleteFetch"]["ageSeconds"] is None
    assert any(w["kind"] == "fetch_after_now" for w in early["dataQualityWarnings"])
    with pytest.raises(ValueError):
        bundle_for(root, "yesterday")


def test_4_deltas_chain_only_consecutive_complete(bundle):
    gh = bundle["sources"]["greenhouse:acme"]["seenCount"]
    assert [d["delta"] for d in gh["consecutiveCompleteDeltas"]] == [1, -1]  # r01->r02, r04->r05; r03 broke the chain
    assert (gh["min"], gh["max"], gh["latest"], gh["count"]) == (2, 3, 2, 4)
    sr = bundle["sources"]["smartrecruiters:acme"]["seenCount"]
    assert [d["delta"] for d in sr["consecutiveCompleteDeltas"]] == [0]


def test_5_unknown_provider_capability_never_sends_headers(tmp_path):
    caps = tmp_path / "caps.json"
    caps.write_text(json.dumps({"registryVersion": "t1", "providers": {}}))
    reg = bundle_for(emit_runs(tmp_path / "runs"), caps=caps)["capabilityRegistry"]["providers"]
    for name in ofe.PROVIDERS:
        assert reg[name] == {"conditionalGet": "unknown", "conditionalHeaders": "never send conditional headers",
                             "sourceNote": None, "declared": False}
    caps.write_text(json.dumps({"registryVersion": "t1", "providers": {"greenhouse": {"conditionalGet": "etag"}}}))
    with pytest.raises(ValueError, match="sourceNote"):
        fsa.load_capabilities(caps)
    caps.write_text(json.dumps({"registryVersion": "t1", "providers": {"greenhouse": {"conditionalGet": "yes", "sourceNote": "x"}}}))
    with pytest.raises(ValueError):
        fsa.load_capabilities(caps)


def test_6_etag_note_round_trips(tmp_path):
    caps = tmp_path / "caps.json"
    note = "SYNTHETIC test note: supplied capability note says listing responses carry ETag"
    caps.write_text(json.dumps({"registryVersion": "t2", "providers": {"greenhouse": {"conditionalGet": "etag", "sourceNote": note}}}))
    reg = bundle_for(emit_runs(tmp_path / "runs"), caps=caps)["capabilityRegistry"]
    assert reg["registryVersion"] == "t2"
    assert reg["providers"]["greenhouse"] == {"conditionalGet": "etag", "sourceNote": note, "declared": True,
                                              "conditionalHeaders": "If-None-Match may be sent (no sender exists here)"}


def test_shipped_registry_is_all_unknown():
    reg = fsa.load_capabilities(fsa.DEFAULT_CAPABILITIES)
    assert {e["conditionalGet"] for e in reg["providers"].values()} == {"unknown"}


def test_7_single_response_providers_never_complete(bundle):
    for key in ("ashby:acme", "lever:acme"):
        s = bundle["sources"][key]
        assert s["currentCompleteStreak"] == 0 and s["completeCount"] == 0
        assert s["completenessReasons"] == {"single_response_source": 5}
        assert s["lastCompleteFetch"] is None and s["seenCount"]["latest"] is None


def test_out_of_order_and_overlap_break_the_chain(tmp_path):
    plan = {"a": [GH2], "b": [GH3], "c": [GH2]}
    times = [("2026-12-01T02:00:00Z", "2026-12-01T02:01:00Z"), ("2026-12-01T01:00:00Z", "2026-12-01T01:01:00Z"),
             ("2026-12-01T02:00:30Z", "2026-12-01T02:05:00Z")]
    b = bundle_for(emit_runs(tmp_path, plan, times))
    kinds = {(w["kind"], w["run"]) for w in b["dataQualityWarnings"] if w["source"] == "greenhouse:acme"}
    assert ("out_of_order_window", "b") in kinds
    assert ("overlapping_window", "c") not in kinds  # c starts after b finished; compared with b, not a
    gh = b["sources"]["greenhouse:acme"]
    assert gh["seenCount"]["consecutiveCompleteDeltas"] == [
        {"from": gh["seenCount"]["consecutiveCompleteDeltas"][0]["from"], "to": gh["lastCompleteFetch"]["fetchRef"], "delta": -1}]
    assert gh["currentCompleteStreak"] == 2
    plan2 = {"a": [GH2], "b": [GH3]}
    times2 = [("2026-12-01T01:00:00Z", "2026-12-01T01:10:00Z"), ("2026-12-01T01:05:00Z", "2026-12-01T01:06:00Z")]
    b2 = bundle_for(emit_runs(tmp_path / "ov", plan2, times2))
    assert [w["kind"] for w in b2["dataQualityWarnings"] if w["source"] == "greenhouse:acme"] == ["overlapping_window"]
    assert b2["sources"]["greenhouse:acme"]["seenCount"]["consecutiveCompleteDeltas"] == []
    assert b2["sources"]["greenhouse:acme"]["currentCompleteStreak"] == 1


def test_summary_mismatch_and_missing_files_warn(tmp_path):
    root = emit_runs(tmp_path, {"r01": [GH2]})
    (root / "r01" / "seen_events.jsonl").unlink()
    kinds = {w["kind"] for w in bundle_for(root)["dataQualityWarnings"]}
    assert {"missing_file", "seen_count_mismatch"} <= kinds


def test_8_not_imported_by_any_run_path_and_no_apply_path():
    for py in HERE.glob("*.py"):
        if py.name.startswith("test_") or py.name == "fetch_stats_aggregator.py":
            continue
        for node in ast.walk(ast.parse(py.read_text(encoding="utf-8"))):
            names = ([a.name for a in node.names] if isinstance(node, (ast.Import, ast.ImportFrom)) else [])
            mod = getattr(node, "module", None) or ""
            assert "fetch_stats_aggregator" not in mod and not any("fetch_stats_aggregator" in n for n in names), py.name
    src = (HERE / "fetch_stats_aggregator.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    imported = {a.name.split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names}
    imported |= {(n.module or "").split(".")[0] for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
    assert imported <= {"__future__", "argparse", "json", "sys", "collections", "pathlib", "typing", "scripts"}
    assert "fetch_evidence import" not in src and "import fetch_evidence" not in src  # never #962's module
    for word in ("--apply", "def apply", "requests", "httpx", "supabase", "psycopg"):
        assert word not in src


def test_9_deterministic(tmp_path):
    a = fsa.run(emit_runs(tmp_path / "x"), NOW, fsa.DEFAULT_CAPABILITIES, tmp_path / "o1")
    fsa.run(emit_runs(tmp_path / "y"), NOW, fsa.DEFAULT_CAPABILITIES, tmp_path / "o2")
    for f in ("fetch_stats_bundle.json", "fetch_stats_summary.md"):
        assert (tmp_path / "o1" / f).read_bytes() == (tmp_path / "o2" / f).read_bytes()
    assert sorted(p.name for p in (tmp_path / "o1").iterdir()) == ["fetch_stats_bundle.json", "fetch_stats_summary.md"]
    assert a["contractVersion"] == "fetch-stats-offline-v1"


def test_10_negative_control(bundle, tmp_path):
    assert bundle["status"] == "OFFLINE_ONLY" and bundle["mode"] == "dry_run"
    for flag in ("livePersistence", "schedulingInput", "expiryInput", "cadenceRecommendation", "approvalEvidence", "productionEvidence"):
        assert bundle[flag] is False
    assert all(s["evidenceBasis"].startswith("fixture-derived") for s in bundle["sources"].values())
    text = json.dumps(bundle).lower()
    for word in ("cadence\":", "nextfetch", "schedule\":", "expire", "approved\": true"):
        assert word not in text
    assert bundle["dataQualityWarnings"]  # warnings exist, yet every flag above stays false
    assert "Not scheduling input" in fsa.summarize(bundle)


def test_cli(tmp_path, capsys):
    assert fsa.main(["--evidence-dir", str(FS / "runs"), "--now", NOW, "--out-dir", str(tmp_path)]) == 0
    assert "OFFLINE_ONLY" in capsys.readouterr().out
    assert json.loads((tmp_path / "fetch_stats_bundle.json").read_text())["sources"]["greenhouse:acme"]["fetchCount"] == 5

