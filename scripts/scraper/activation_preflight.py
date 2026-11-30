"""Offline scraper activation preflight: row 51 source-policy execution audit and owner approval gates.

Read-only. It reads repository files and imports two repository modules to check the JobSpy gate. It makes no
request, runs no ingestion, writes no registry, workflow or database, and sends nothing. A gate's status is not an
activation: the owner runs any activation outside this tool. Nothing here is a legal or redistribution conclusion.

    python -m scripts.scraper.activation_preflight            # prints the row 51 audit JSON for this checkout
"""

from __future__ import annotations

import ast
import io
import json
import re
import sys
import tokenize
from pathlib import Path
from typing import Any, Callable

REPO = Path(__file__).resolve().parent.parent.parent
CONTRACT_VERSION = "scraper-activation-preflight-v1"

SOURCES = {name: re.compile(name, re.I) for name in ("linkedin", "indeed", "jobspy", "naukri", "glassdoor", "ziprecruiter")}

# Ingestion/scraper code and workflow configuration. Product/UI code (onboarding, apply links, logos) is out of scope.
SCAN_SCOPE = ("scripts/scraper", "scripts/adapters", "scripts/utils", "scripts/config", "scripts/ingest.ts", "scripts/cleanup.ts",
              "scripts/board-ingest.ts", "scripts/board-discovery.ts", "scripts/discovery.ts", "scripts/ats-dry-plan.ts",
              "src/lib/ingestion", "src/lib/jobs/sourcePolicy.ts", ".github/workflows", "SOURCES.md")
SELF = ("scripts/scraper/activation_preflight.py",)  # this checker names every identifier by design
SUFFIXES = {".py", ".ts", ".js", ".mjs", ".yml", ".yaml", ".txt", ".json", ".md", ".toml"}

# One state per hit, strongest first. Absent is a per-source result only.
STATES = ("active_code_path", "disabled", "not_a_source", "fixture_or_test", "comment_or_docs")
ABSENT = "absent"


def _jobspy_blocked() -> bool:
    """Runtime gate: every configured JobSpy site is blocked and the runner does not plan a JobSpy source."""
    from scripts.scraper import fetch_aggregators_and_india as agg
    from scripts.scraper import run_ingestion as ri
    return (all(s in agg.BLOCKED_JOBSPY_SITES for s in agg.JOBSPY_SITES)
            and not any(p.get("kind") == "jobspy" for p in ri.plan_sources({})))


# Reviewed gates. A code hit is `disabled` only when a gate covers it and the gate holds; any other code hit is
# reported as `active_code_path` so a new mention fails closed.
# kind "runtime": every code hit in the file, while check() is true. "block": hits inside the named constant.
# "line": hits on a line containing the marker.
GATES: list[dict[str, Any]] = [
    {"kind": "runtime", "check": _jobspy_blocked, "reason": "JobSpy gate: all sites in BLOCKED_JOBSPY_SITES, not planned",
     "paths": ("scripts/scraper/fetch_aggregators_and_india.py", "scripts/scraper/run_ingestion.py",
               "scripts/scraper/persistence.py", "scripts/scraper/requirements.txt")},
    {"kind": "block", "path": "scripts/utils/polite-fetch.ts", "marker": "FORBIDDEN_DOMAINS", "reason": "fetch deny-list"},
    {"kind": "block", "path": "scripts/scraper/intake_triage.py", "marker": "JOB_SOCIAL_HOSTS", "reason": "intake rejects job-board hosts"},
    {"kind": "block", "path": "src/lib/jobs/sourcePolicy.ts", "marker": "HIDDEN_SOURCE_TYPE", "reason": "legacy jobspy rows hidden from reads"},
    {"kind": "line", "path": "scripts/discovery.ts", "marker": "!name.includes('Glassdoor')", "reason": "discovery exclusion filter"},
    {"kind": "line", "path": "scripts/ats-dry-plan.ts", "marker": "**Third-Party Scraping**", "state": "comment_or_docs",
     "reason": "prose inside the generated markdown report template"},
    {"kind": "line", "path": "scripts/scraper/enrichment.py", "marker": '"linkedin", "atlassian"', "state": "not_a_source",
     "reason": "LinkedIn as an employer name in a big-tech list"},
]


def _is_test_path(rel: str) -> bool:
    name = rel.rsplit("/", 1)[-1]
    return name.startswith(("test_", "test-")) or "/__tests__/" in f"/{rel}" or "/fixtures/" in f"/{rel}"


def _python_comment_spans(text: str) -> tuple[set[int], dict[int, int]]:
    """Docstring line numbers and {line: column where a # comment starts}."""
    doc_lines: set[int] = set()
    try:
        for node in ast.walk(ast.parse(text)):
            body = getattr(node, "body", None)
            if isinstance(body, list) and body and isinstance(body[0], ast.Expr) \
                    and isinstance(body[0].value, ast.Constant) and isinstance(body[0].value.value, str):
                doc_lines.update(range(body[0].lineno, (body[0].end_lineno or body[0].lineno) + 1))
    except SyntaxError:
        pass
    comments: dict[int, int] = {}
    try:
        for tok in tokenize.generate_tokens(io.StringIO(text).readline):
            if tok.type == tokenize.COMMENT:
                comments[tok.start[0]] = tok.start[1]
    except (tokenize.TokenError, IndentationError):
        pass
    return doc_lines, comments


def _block_lines(lines: list[str], marker: str) -> set[int]:
    """1-based lines of the first `marker = [...]`-style definition, until its brackets close."""
    definition = re.compile(re.escape(marker) + r"\b[^=\n]*=")
    for i, line in enumerate(lines):
        if not definition.search(line):
            continue
        depth, out = 0, set()
        for j in range(i, len(lines)):
            out.add(j + 1)
            depth += sum(lines[j].count(c) for c in "([{") - sum(lines[j].count(c) for c in ")]}")
            if depth <= 0:
                break
        return out
    return set()


def classify_file(rel: str, text: str, gates: list[dict] | None = None) -> list[dict]:
    """Every source-identifier hit in one file as {path, line, source, state, evidence, reason}."""
    gates = GATES if gates is None else gates
    lines = text.splitlines()
    suffix = Path(rel).suffix.lower()
    doc_lines, py_comments = _python_comment_spans(text) if suffix == ".py" else (set(), {})
    my_gates = [g for g in gates if rel in g.get("paths", (g.get("path"),))]
    blocks = {id(g): _block_lines(lines, g["marker"]) for g in my_gates if g["kind"] == "block"}
    runtime_ok = {id(g): bool(g["check"]()) for g in my_gates if g["kind"] == "runtime"}
    hits = []
    for n, line in enumerate(lines, 1):
        for source, rx in SOURCES.items():
            for m in rx.finditer(line):
                state, reason = _state(rel, suffix, n, m.start(), line, doc_lines, py_comments, my_gates, blocks, runtime_ok)
                hits.append({"path": rel, "line": n, "source": source, "state": state, "reason": reason,
                             "evidence": line.strip()[:160]})
                break  # one hit per source per line
    return hits


def _state(rel, suffix, n, col, line, doc_lines, py_comments, gates, blocks, runtime_ok) -> tuple[str, str]:
    if _is_test_path(rel):
        return "fixture_or_test", "test or fixture file"
    if suffix == ".md":
        return "comment_or_docs", "markdown document"
    stripped = line.lstrip()
    if suffix == ".py" and (n in doc_lines or (n in py_comments and col >= py_comments[n])):
        return "comment_or_docs", "python comment or docstring"
    if suffix in {".ts", ".js", ".mjs"} and stripped.startswith(("//", "/*", "*")):
        # shortcut: only whole-line TS comments are detected; an inline // comment counts as code (fails closed).
        return "comment_or_docs", "line comment"
    if suffix in {".yml", ".yaml", ".txt", ".toml"} and (stripped.startswith("#") or " #" in line[:col]):
        return "comment_or_docs", "config comment"
    for g in gates:
        covered = ((g["kind"] == "runtime" and runtime_ok[id(g)]) or (g["kind"] == "block" and n in blocks[id(g)])
                   or (g["kind"] == "line" and g["marker"] in line))
        if covered:
            return g.get("state", "disabled"), g["reason"]
    return "active_code_path", "code reference with no verified gate: needs review"


def scan(root: Path = REPO, scope: tuple[str, ...] = SCAN_SCOPE, gates: list[dict] | None = None) -> dict:
    files, missing = [], []
    for entry in scope:
        p = root / entry
        if p.is_file():
            files.append(p)
        elif p.is_dir():
            files.extend(sorted(f for f in p.rglob("*") if f.is_file() and f.suffix.lower() in SUFFIXES))
        else:
            missing.append(entry)
    hits: list[dict] = []
    for f in files:
        try:
            text = f.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        rel = f.relative_to(root).as_posix()
        if rel not in SELF:
            hits.extend(classify_file(rel, text, gates))
    summary = {}
    for source in SOURCES:
        mine = [h for h in hits if h["source"] == source]
        counts = {s: sum(h["state"] == s for h in mine) for s in STATES}
        summary[source] = {"overall": next((s for s in STATES if counts[s]), ABSENT), "counts": counts,
                           "files": sorted({h["path"] for h in mine})}
    return {"contract_version": CONTRACT_VERSION, "kind": "row51_source_policy_execution_audit", "scope": list(scope),
            "scope_missing": missing, "files_scanned": len(files), "summary": summary, "hits": hits,
            "legal_conclusion": None, "requests_made": 0}


# ---- Stack activation preflight ---------------------------------------------------------------------------------

MERGE_ORDER = (883, 933, 937, 939)

# Checks a reviewer or CI can run from the repository alone. Passing all of them authorizes nothing.
CODE_CHECKS = (
    "python -m pytest -q scripts/scraper/ passes on main after each merge",
    "verified_board_pipeline CONTRACT_VERSION == verified-board-pipeline-v1, FIRST_WAVE_CAP == 200",
    "ingest_scale_plan CONTRACT_VERSION == ingest-scale-plan-v1 and alerts_sent is false in fixture output",
    "ats_coverage_matrix CONTRACT_VERSION == ats-coverage-matrix-v1 and live_coverage_claim is false",
    "fixture CLI outputs reproduce the sample counts in each docs/proposed/*_schema.md",
    "row 51 audit: no active_code_path hit for linkedin, indeed or jobspy",
)

# Owner decisions. Each gate stays blocked until the owner records an approval for exactly that gate.
OWNER_GATES = {
    "merge_stack": "merge #883, #933, #937, #939 in order",
    "registry_write": "write verified boards into data/ats-company-registry.json or scripts/scraper/company_seeds.json",
    "live_verification_wave": "run the first live verification wave (<= 200 boards)",
    "workflow_change": "change ingest.yml / python-ingest.yml / board-ingest.yml (sharding, cadence, sources)",
    "alert_delivery": "turn on delivery of ingest health alerts",
    "adapter_build": "build or activate a new custom career-page or vendor adapter",
    "country_rollout": "add a country to ingestion or the country dropdown",
}
APPROVAL_FIELDS = ("approved_by", "approved_at", "approval_ref")
REAL_EXPORT_KIND = "real_supplied_export"


def gate_status(gate: str, evidence: dict | None = None) -> dict:
    """blocked unless the owner approved this exact gate; the adapter gate also needs a real supplied-export run.

    Any other evidence (URL patterns, fixture counts, docs mentions, passing tests) is listed as ignored."""
    if gate not in OWNER_GATES:
        raise ValueError(f"unknown gate: {gate}")
    evidence = dict(evidence or {})
    missing = []
    approval = evidence.pop("owner_approval", None)
    if not (isinstance(approval, dict) and approval.get("gate") == gate
            and all(isinstance(approval.get(f), str) and approval[f].strip() for f in APPROVAL_FIELDS)):
        missing.append("owner_approval")
    if gate == "adapter_build":
        run = evidence.pop("supplied_export_run", None)
        if not (isinstance(run, dict) and run.get("kind") == REAL_EXPORT_KIND and isinstance(run.get("company_rows"), int)
                and run["company_rows"] > 0 and run.get("matrix_contract_version") == "ats-coverage-matrix-v1"):
            missing.append("supplied_export_run")
    return {"gate": gate, "action": OWNER_GATES[gate], "status": "blocked" if missing else "approved_for_owner_execution",
            "missing": missing, "ignored_evidence": sorted(evidence), "performed_here": False}


def adapter_candidate_status(candidate: dict, evidence: dict | None = None) -> dict:
    """A #939 row76 candidate: never built here; at most approved for the owner to commission."""
    g = gate_status("adapter_build", evidence)
    return {"pattern": candidate.get("pattern"), "adapter_built": False, "works_live": "unknown",
            "evidence_basis": "fixture_or_supplied_export_only", "gate": g}


ADAPTER_APPROVAL_TEMPLATE = ("pattern", "sample_source_rows", "url_shapes", "vendor_evidence", "fixture_cases",
                             "rate_limit_rules", "failure_behavior", "rollback")


def row53_packet(matrix: dict) -> dict:
    """Owner decision template per country from a #939 ats_coverage_matrix.json. No coverage or job-total claim."""
    if matrix.get("contract_version") != "ats-coverage-matrix-v1":
        raise ValueError("expected an ats-coverage-matrix-v1 matrix")
    rows = []
    for c in matrix.get("row13", {}).get("countries", []):
        code = c["country"]
        rows.append({
            "country": code,
            "country_field_quality": {"UNKNOWN": "missing_or_unrecognized", "CONFLICTING": "conflicting"}.get(code, "explicit"),
            "companies_with_supported_board": c.get("verified_supported", 0) + c.get("already_registered", 0),
            "unverified_candidates": c.get("unverified_candidate", 0),
            "missing_source_coverage": c.get("unsupported_ats", 0) + c.get("custom_page", 0) + c.get("ats_incomplete", 0),
            "conflicting_ats": c.get("conflicting_ats", 0),
            "licensing_procurement": "unresolved",
            "refresh_cadence": "owner_to_decide",
            "live_job_total": "not_measured",
            "decision": "pending_owner",
        })
    gap = matrix.get("coverage_gap_summary", {})
    return {"contract_version": CONTRACT_VERSION, "kind": "row53_owner_decision_packet",
            "source_matrix_analysis_date": matrix.get("analysis_date"), "countries": rows,
            "unknown_country_companies": gap.get("unknown_country_companies", 0),
            "conflicting_country_companies": gap.get("conflicting_country_companies", 0),
            "procurement_complete": False, "country_coverage_claim": False, "live_coverage_claim": False}


def main(argv: list[str] | None = None) -> int:
    report = scan()
    if argv and "--summary" in argv:
        report = {k: v for k, v in report.items() if k != "hits"}
    json.dump(report, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
