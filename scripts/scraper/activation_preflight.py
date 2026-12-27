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

# A board-config entry names an EMPLOYER, not a provider. A Greenhouse board whose company name or slug contains
# "linkedin" ("Talon.One LinkedIn Jobs", "Teneo external feed for LinkedIn") is an employer syndicating its own jobs
# through Greenhouse; the audit used to read that as a LinkedIn code path because it scanned for the word alone.
# What makes an entry a reference to a banned source is what it points at: the provider type, or a target host on the
# provider's own domain. Only that counts, and everything else in a board config is not_a_source.
CONFIG_ENTRY_FILES = re.compile(r"^scripts/config/[^/]+\.json$")
PROVIDER_TYPES = frozenset({"linkedin", "indeed", "jobspy"})
PROVIDER_HOSTS = re.compile(r"(?:^|\.)(?:linkedin\.com|indeed\.com|jobspy\.[a-z0-9.-]+)$", re.I)


def _config_entry_lines(text: str) -> dict[int, bool]:
    """Line number -> True when that line's board-config entry names a banned provider.

    Empty when the file is not a list of {id, type, target} entries, so a config file of another shape keeps the
    old line scan rather than silently passing. Entries are short and contiguous; an entry starts at its `"id"` line,
    which is how the span is recovered without a JSON parser that reports line numbers.
    """
    lines = text.splitlines()
    starts = [i for i, line in enumerate(lines) if '"id"' in line]
    if not starts:
        return {}
    try:
        entries = json.loads(text)
    except Exception:
        return {}
    if not isinstance(entries, list) or not all(isinstance(e, dict) and "id" in e for e in entries):
        return {}
    if len(starts) != len(entries):
        return {}
    starts.append(len(lines))
    out: dict[int, bool] = {}
    for a, b in zip(starts, starts[1:]):
        block = "\n".join(lines[a:b])
        m_type = re.search(r'"type"\s*:\s*"([^"]*)"', block)
        m_target = re.search(r'"target"\s*:\s*"([^"]*)"', block)
        provider_type = (m_type.group(1) if m_type else "").strip().lower()
        target = (m_target.group(1) if m_target else "").strip().lower()
        host = re.sub(r"^https?://", "", target).split("/")[0]
        is_provider = provider_type in PROVIDER_TYPES or bool(PROVIDER_HOSTS.search(host))
        for n in range(a, b):
            out[n + 1] = is_provider
    return out

# Ingestion/scraper code and workflow configuration. Product/UI code (onboarding, apply links, logos) is out of scope.
SCAN_SCOPE = ("scripts/scraper", "scripts/adapters", "scripts/utils", "scripts/config", "scripts/ingest.ts", "scripts/cleanup.ts",
              "scripts/board-ingest.ts", "scripts/board-discovery.ts", "scripts/discovery.ts", "scripts/ats-dry-plan.ts",
              "src/lib/ingestion", "src/lib/jobs/sourcePolicy.ts", ".github/workflows", "SOURCES.md")
SELF = ("scripts/scraper/activation_preflight.py",  # this checker and its reviewed deny-list name every identifier by design
        "scripts/scraper/preflight_deny_lists.reviewed.json")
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


# Deny-lists added by unmerged PRs (#890, #883). Their constant lines count as gated only while every entry in code
# has a reviewed entry (reason + source ref) in REVIEWED_DENY_LISTS_PATH; otherwise they stay active_code_path.
DENY_LISTS = (
    {"list": "_SKIP_HOSTS", "path": "scripts/scraper/ats_discovery.py", "pr": 890},
    {"list": "_THIRD_PARTY", "path": "scripts/scraper/seed_proposal.py", "pr": 883},
)
DENY_REVIEW_CONTRACT = "preflight-deny-list-review-v1"
REVIEWED_DENY_LISTS_PATH = Path(__file__).resolve().parent / "preflight_deny_lists.reviewed.json"


def extract_string_list(text: str, name: str) -> tuple[str, list[str] | None, int | None]:
    """(status, entries, line) for a module-level `name = (...)` of string literals, read with ast (never imported).
    status: found | list_absent | unparseable."""
    try:
        tree = ast.parse(text)
    except SyntaxError:
        return "unparseable", None, None
    for node in tree.body:
        targets = node.targets if isinstance(node, ast.Assign) else [node.target] if isinstance(node, ast.AnnAssign) else []
        if any(isinstance(t, ast.Name) and t.id == name for t in targets):
            v = node.value
            if isinstance(v, (ast.Tuple, ast.List, ast.Set)) and all(isinstance(e, ast.Constant) and isinstance(e.value, str) for e in v.elts):
                return "found", [e.value for e in v.elts], node.lineno
            return "unparseable", None, node.lineno
    return "list_absent", None, None


def _reviewed_entries(reviewed: Any, name: str) -> tuple[dict[str, dict], str | None]:
    """{entry: record} for entries with a non-empty reason and source_ref, plus a problem string if the file is bad."""
    if not isinstance(reviewed, dict) or reviewed.get("contract_version") != DENY_REVIEW_CONTRACT:
        return {}, f"reviewed deny-list file must be {DENY_REVIEW_CONTRACT}"
    lst = (reviewed.get("lists") or {}).get(name)
    if not isinstance(lst, dict) or not isinstance(lst.get("entries"), list):
        return {}, f"reviewed deny-list file has no entries for {name}"
    out = {}
    for e in lst["entries"]:
        if isinstance(e, dict) and isinstance(e.get("entry"), str) and all(
                isinstance(e.get(f), str) and e[f].strip() for f in ("reason", "source_ref")):
            out[e["entry"]] = e
    return out, None


def review_deny_lists(root: Path = REPO, reviewed: Any = None) -> dict:
    """Gate every DENY_LISTS entry against the reviewed file. Fails closed on any code entry without a review;
    reviewed entries no longer in code are reported stale (warning) and never pass or fail anything else."""
    if reviewed is None:
        try:
            reviewed = json.loads(REVIEWED_DENY_LISTS_PATH.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            reviewed = None
    results = []
    for d in DENY_LISTS:
        res = {"list": d["list"], "path": d["path"], "pr": d["pr"], "status": None, "line": None, "code_entries": 0,
               "reviewed_entries": 0, "ungated": [], "stale": [], "problems": []}
        good, problem = _reviewed_entries(reviewed, d["list"])
        res["reviewed_entries"] = len(good)
        if problem:
            res["problems"].append(problem)
        p = root / d["path"]
        if not p.is_file():
            res["status"] = "source_absent"  # nothing in code to gate on this tree; reported, not a silent pass
            results.append(res)
            continue
        status, entries, line = extract_string_list(p.read_text(encoding="utf-8"), d["list"])
        res["line"] = line
        if status != "found":
            res["status"] = "failed" if status == "unparseable" else "list_absent"
            if status == "unparseable":
                res["problems"].append(f"{d['list']} is not a literal list of strings; cannot be reviewed")
            res["stale"] = [{"entry": e, "list": d["list"], "path": d["path"], "source_ref": good[e]["source_ref"]} for e in sorted(good)]
            results.append(res)
            continue
        res["code_entries"] = len(entries)
        res["ungated"] = [{"entry": e, "list": d["list"], "path": d["path"], "line": line} for e in sorted(set(entries)) if e not in good]
        res["stale"] = [{"entry": e, "list": d["list"], "path": d["path"], "source_ref": good[e]["source_ref"]}
                        for e in sorted(set(good) - set(entries))]
        res["status"] = "failed" if res["ungated"] or problem else "passed"
        results.append(res)
    failed = [r for r in results if r["status"] == "failed"]
    return {"contract_version": DENY_REVIEW_CONTRACT, "status": "failed" if failed else "passed", "lists": results,
            "warnings": [f"stale reviewed entry {s['entry']!r} ({s['list']}, {s['path']}) is not in code" for r in results for s in r["stale"]]
            + [f"{r['list']} ({r['path']}): {r['status']}" for r in results if r["status"] in ("source_absent", "list_absent")]}


def deny_list_gates(review: dict) -> list[dict]:
    """A block gate per deny-list: 'disabled' when its review passed, otherwise an explicit active_code_path gate."""
    gates = []
    for r in review["lists"]:
        if r["status"] == "passed":
            gates.append({"kind": "block", "path": r["path"], "marker": r["list"],
                          "reason": f"reviewed deny-list {r['list']} (#{r['pr']}): every entry has a reviewed reason"})
        elif r["status"] == "failed":
            names = ", ".join(u["entry"] for u in r["ungated"]) or "; ".join(r["problems"])
            gates.append({"kind": "block", "path": r["path"], "marker": r["list"], "state": "active_code_path",
                          "reason": f"deny-list review failed for {r['list']} ({r['path']}): ungated {names}"})
    return gates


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
    config_lines = _config_entry_lines(text) if CONFIG_ENTRY_FILES.match(rel) else {}
    my_gates = [g for g in gates if rel in g.get("paths", (g.get("path"),))]
    blocks = {id(g): _block_lines(lines, g["marker"]) for g in my_gates if g["kind"] == "block"}
    runtime_ok = {id(g): bool(g["check"]()) for g in my_gates if g["kind"] == "runtime"}
    hits = []
    for n, line in enumerate(lines, 1):
        for source, rx in SOURCES.items():
            for m in rx.finditer(line):
                state, reason = _state(rel, suffix, n, m.start(), line, doc_lines, py_comments, my_gates, blocks,
                                       runtime_ok, config_lines)
                hits.append({"path": rel, "line": n, "source": source, "state": state, "reason": reason,
                             "evidence": line.strip()[:160]})
                break  # one hit per source per line
    return hits


def _state(rel, suffix, n, col, line, doc_lines, py_comments, gates, blocks, runtime_ok,
           config_lines: dict[int, bool] | None = None) -> tuple[str, str]:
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
    # A board config entry that is not a provider is an employer mentioning the name, not a code path to it.
    if config_lines and n in config_lines and not config_lines[n]:
        return "not_a_source", "employer board whose name or slug mentions the source; its provider and target host are not that source"
    for g in gates:
        covered = ((g["kind"] == "runtime" and runtime_ok[id(g)]) or (g["kind"] == "block" and n in blocks[id(g)])
                   or (g["kind"] == "line" and g["marker"] in line))
        if covered:
            return g.get("state", "disabled"), g["reason"]
    return "active_code_path", "code reference with no verified gate: needs review"


def scan(root: Path = REPO, scope: tuple[str, ...] = SCAN_SCOPE, gates: list[dict] | None = None,
         reviewed: Any = None) -> dict:
    review = review_deny_lists(root, reviewed)
    if gates is None:
        gates = GATES + deny_list_gates(review)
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
    active = sum(v["counts"]["active_code_path"] for v in summary.values())
    return {"contract_version": CONTRACT_VERSION, "kind": "row51_source_policy_execution_audit", "scope": list(scope),
            "scope_missing": missing, "files_scanned": len(files), "summary": summary, "hits": hits,
            "deny_list_review": review, "audit_passed": active == 0 and review["status"] == "passed",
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
    return 0 if report["audit_passed"] else 1  # fail closed: an ungated mention or deny-list entry is exit 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
