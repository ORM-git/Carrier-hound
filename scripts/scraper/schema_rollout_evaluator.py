"""Row 83 offline half, DRY RUN ONLY: a declared-shape registry built from the repo's migration files, consistency
checks over it, and an evaluation of an owner-supplied preflight output against it.

No database connection, no credentials, no SQL is ever run: migration files are read as text. Without a preflight
fixture of origin `supplied_preflight_output`, every object's DB state is unknown and the output says
"Live DB state established: false". A file header is never read as proof of DB state.

Registry: tables, columns, indexes, triggers (keyed table.trigger), functions (keyed by name; overloads collapse) and
views, each with the declaring file and its date prefix. Comments, quoted strings and dollar-quoted bodies are
stripped before parsing, so nothing inside a function body counts as a declaration.
Findings: duplicate_declaration (table/index/trigger/view declared in more than one file), column_type_conflict,
function_redefinition (informational) and referenced_not_declared (a table altered, indexed, triggered, given a policy
or referenced by a foreign key without being declared in the scanned files). Each names its files.
Files whose leading comment block says NOT APPLIED (on a line naming no other migration) are listed apart.

Preflight (schema-rollout-preflight-v1): per object declared_and_observed / declared_not_observed /
observed_not_declared, or unknown for every object when the origin is repo_test_fixture or no preflight is given.
Rollout evidence per migration comes only from a supplied preflight (migrationsRecorded, or all its declared objects
observed); a migration with none is reported as having no evidence, never as run.

Owner-gated and NOT claimed here: running the real preflight, choosing and running any migration, and DB state.

  python -m scripts.scraper.schema_rollout_evaluator [--migrations-dir DIR ...] [--preflight P.json] --out-dir out/
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

CONTRACT_VERSION = "schema-rollout-dry-run-v1"
STATUS = "DRY_RUN_ONLY"
EVIDENCE_BASIS = "fixture-derived; not production evidence"
PREFLIGHT_CONTRACT = "schema-rollout-preflight-v1"
ORIGINS = ("supplied_preflight_output", "repo_test_fixture")
HONESTY_FALSE = "Live DB state established: false"
HONESTY_TRUE = "DB state taken from a supplied preflight output (owner-supplied; not checked here)"
REPO_ROOT = Path(__file__).resolve().parent.parent.parent
DEFAULT_DIRS = ("supabase/migrations", "docs/proposed/executable")
KINDS = ("table", "column", "index", "trigger", "function", "view")
NEGATIVE_CONTROL = {"dbConnection": False, "livePreflight": False, "migrationApplied": False, "productionEvidence": False,
                    "credentialsUsed": False, "applied": False}

NAME = r'(?:"?[\w]+"?\s*\.\s*)?"?[\w]+"?'
DATE = re.compile(r"^(\d{8}[a-z]?)_")
OTHER_ID = re.compile(r"\b(\d{8}[a-z]?)\b")
CONSTRAINT_WORDS = ("constraint", "primary", "unique", "check", "foreign", "exclude", "like")
COL_STOP = re.compile(r"\s(?:not\s+null|null|default|primary|unique|check|references|constraint|generated|collate)\b", re.I)


def norm(name: str) -> str:
    n = re.sub(r'\s|"', "", name).lower()
    return n if "." in n else f"public.{n}"


def strip_sql(text: str) -> str:
    text = re.sub(r"\$([A-Za-z_]*)\$.*?\$\1\$", " $body$ ", text, flags=re.S)
    text = re.sub(r"/\*.*?\*/", " ", text, flags=re.S)
    text = re.sub(r"--[^\n]*", " ", text)
    return re.sub(r"'(?:[^']|'')*'", "''", text)


def split_top(s: str) -> list[str]:
    out, depth, cur = [], 0, []
    for ch in s:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == "," and depth == 0:
            out.append("".join(cur).strip())
            cur = []
        else:
            cur.append(ch)
    if "".join(cur).strip():
        out.append("".join(cur).strip())
    return out


def annotated_not_applied(text: str, own: str | None) -> bool:
    for line in text.splitlines():
        s = line.strip()
        if s and not s.startswith("--"):
            break  # header ends at the first statement line
        if "not applied" in s.lower() and not any(i != own for i in OTHER_ID.findall(s)):
            return True
    return False


def parse_file(path: Path, label: str) -> dict[str, Any]:
    text = path.read_text(encoding="utf-8")
    m = DATE.match(path.name)
    own = m.group(1) if m else None
    decls, refs, drops = [], [], []

    def decl(kind, name, **kw):
        decls.append({"kind": kind, "name": name, "file": label, "datePrefix": own, **kw})

    for stmt in strip_sql(text).split(";"):
        s = " ".join(stmt.split())
        if not s:
            continue
        low = s.lower()
        if mt := re.match(rf"create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?({NAME})\s*\((.*)\)", s, re.I):
            t = norm(mt.group(1))
            decl("table", t, guarded="if not exists" in low[:80])
            for item in split_top(mt.group(2)):
                first = item.split()[0].strip('"').lower() if item.split() else ""
                for r in re.findall(rf"\breferences\s+({NAME})", item, re.I):
                    refs.append({"table": norm(r), "file": label, "via": "foreign key"})
                if first and first not in CONSTRAINT_WORDS:
                    decl("column", f"{t}.{first}", type=COL_STOP.split(" " + " ".join(item.split()[1:]))[0].strip().lower())
        elif mt := re.match(rf"alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?({NAME})\s+(.*)$", s, re.I):
            t = norm(mt.group(1))
            refs.append({"table": t, "file": label, "via": "alter table"})
            for act in split_top(mt.group(2)):
                for r in re.findall(rf"\breferences\s+({NAME})", act, re.I):
                    refs.append({"table": norm(r), "file": label, "via": "foreign key"})
                if ma := re.match(r"add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?(\"?\w+\"?)\s+(.*)$", act, re.I):
                    col = ma.group(1).strip('"').lower()
                    if col not in CONSTRAINT_WORDS:
                        decl("column", f"{t}.{col}", type=COL_STOP.split(" " + ma.group(2))[0].strip().lower())
                elif md := re.match(r"drop\s+column\s+(?:if\s+exists\s+)?(\"?\w+\"?)", act, re.I):
                    drops.append({"kind": "column", "name": f"{t}.{md.group(1).strip(chr(34)).lower()}", "file": label})
        elif mt := re.match(rf"create\s+(?:unique\s+)?index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?({NAME})\s+on\s+(?:only\s+)?({NAME})", s, re.I):
            decl("index", norm(mt.group(1)), guarded="if not exists" in low[:120])
            refs.append({"table": norm(mt.group(2)), "file": label, "via": "index"})
        elif mt := re.match(rf"create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+({NAME})\s.*?\son\s+({NAME})", s, re.I):
            t = norm(mt.group(2))
            decl("trigger", f"{t}.{mt.group(1).strip(chr(34)).lower()}", guarded="or replace" in low[:40])
            refs.append({"table": t, "file": label, "via": "trigger"})
        elif mt := re.match(rf"create\s+(?:or\s+replace\s+)?function\s+({NAME})\s*\(", s, re.I):
            decl("function", norm(mt.group(1)), guarded="or replace" in low[:40])
        elif mt := re.match(rf"create\s+(?:or\s+replace\s+)?(?:materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?({NAME})", s, re.I):
            decl("view", norm(mt.group(1)), guarded="or replace" in low[:40] or "if not exists" in low[:80])
        elif mt := re.match(rf"create\s+policy\s+.*?\son\s+({NAME})", s, re.I):
            refs.append({"table": norm(mt.group(1)), "file": label, "via": "policy"})
        elif mt := re.match(rf"drop\s+(table|index|trigger|function|view|materialized\s+view)\s+(?:concurrently\s+)?(?:if\s+exists\s+)?({NAME})(?:\s+on\s+({NAME}))?", s, re.I):
            kind = "view" if "view" in mt.group(1).lower() else mt.group(1).lower()
            name = f"{norm(mt.group(3))}.{mt.group(2).strip(chr(34)).lower()}" if kind == "trigger" and mt.group(3) else norm(mt.group(2))
            drops.append({"kind": kind, "name": name, "file": label})
    return {"file": label, "datePrefix": own, "annotatedNotApplied": annotated_not_applied(text, own),
            "declarations": decls, "references": refs, "drops": drops}


def build_registry(dirs: list[Path]) -> dict[str, Any]:
    files = []
    for d in dirs:
        base = d if d.is_absolute() else REPO_ROOT / d
        for p in sorted(base.glob("*.sql")):
            try:
                label = p.relative_to(REPO_ROOT).as_posix()
            except ValueError:
                label = p.name
            files.append(parse_file(p, label))
    files.sort(key=lambda f: (f["datePrefix"] or "~", f["file"]))  # date order; undated files last
    objects: dict[str, dict[str, Any]] = {}
    for f in files:
        for dcl in f["declarations"]:
            o = objects.setdefault(f"{dcl['kind']}:{dcl['name']}", {"kind": dcl["kind"], "name": dcl["name"], "declaredIn": [],
                                                                  "droppedIn": [], "types": {}})
            o["declaredIn"].append({"file": f["file"], "datePrefix": f["datePrefix"], "annotatedNotApplied": f["annotatedNotApplied"]})
            if "type" in dcl:
                o["types"][f["file"]] = dcl["type"]
        for dr in f["drops"]:
            key = f"{dr['kind']}:{dr['name']}"
            if key in objects:
                objects[key]["droppedIn"].append(f["file"])
    order = {f["file"]: i for i, f in enumerate(files)}
    for o in objects.values():
        last_decl = max(order[x["file"]] for x in o["declaredIn"])
        o["finalState"] = "dropped" if o["droppedIn"] and max(order[d] for d in o["droppedIn"]) > last_decl else "declared"
        if not o["types"]:
            del o["types"]
    findings = []
    for key, o in sorted(objects.items()):
        decl_files = sorted({x["file"] for x in o["declaredIn"]})
        if len(decl_files) > 1 and o["kind"] in ("table", "index", "trigger", "view"):
            findings.append({"kind": "duplicate_declaration", "object": key, "files": decl_files})
        if len(decl_files) > 1 and o["kind"] == "function":
            findings.append({"kind": "function_redefinition", "object": key, "files": decl_files, "severityNote": "informational"})
        if o["kind"] == "column" and len(set(o.get("types", {}).values())) > 1:
            findings.append({"kind": "column_type_conflict", "object": key, "files": sorted(o["types"]), "types": o["types"]})
    declared_tables = {o["name"] for o in objects.values() if o["kind"] in ("table", "view")}
    missing: dict[str, set[str]] = {}
    for f in files:
        for r in f["references"]:
            if r["table"] not in declared_tables:
                missing.setdefault(r["table"], set()).add(f["file"])
    findings += [{"kind": "referenced_not_declared", "object": f"table:{t}", "files": sorted(fs)} for t, fs in sorted(missing.items())]
    return {"files": [{k: f[k] for k in ("file", "datePrefix", "annotatedNotApplied")} | {"declared": len(f["declarations"])} for f in files],
            "objects": dict(sorted(objects.items())), "findings": findings,
            "annotatedNotAppliedFiles": [f["file"] for f in files if f["annotatedNotApplied"]],
            "otherFiles": [f["file"] for f in files if not f["annotatedNotApplied"]],
            "_perFile": {f["file"]: f for f in files}}


def check_preflight(p: Any) -> dict[str, Any]:
    if not isinstance(p, dict) or p.get("contractVersion") != PREFLIGHT_CONTRACT:
        raise ValueError(f"preflight: contractVersion must be {PREFLIGHT_CONTRACT!r}")
    if p.get("origin") not in ORIGINS:
        raise ValueError(f"preflight: origin must be one of {ORIGINS}")
    obs = p.get("observed")
    if not isinstance(obs, dict) or set(obs) - set(KINDS) or not all(isinstance(v, list) for v in obs.values()):
        raise ValueError(f"preflight: observed must map {KINDS} to lists")
    if not isinstance(p.get("migrationsRecorded", []), list):
        raise ValueError("preflight: migrationsRecorded must be a list")
    return p


def evaluate(registry: dict[str, Any], preflight: dict[str, Any] | None) -> dict[str, Any]:
    if preflight is not None:
        check_preflight(preflight)
    supplied = preflight is not None and preflight["origin"] == "supplied_preflight_output"
    observed = set()
    if supplied:
        for kind, names in preflight["observed"].items():
            observed |= {f"{kind}:{n if kind in ('trigger', 'column') and str(n).count('.') >= 2 else norm(str(n))}".lower() for n in names}
    states = {}
    for key, o in registry["objects"].items():
        if not supplied:
            states[key] = "unknown"
        elif o["finalState"] == "dropped":
            states[key] = "observed_not_declared" if key in observed else "dropped_not_observed"
        else:
            states[key] = "declared_and_observed" if key in observed else "declared_not_observed"  # state: not observed
    for key in sorted(observed - set(registry["objects"])):
        states[key] = "observed_not_declared"
    recorded = {str(x).lower() for x in (preflight or {}).get("migrationsRecorded", [])} if supplied else set()
    rollout = []
    for f in registry["files"]:
        per = registry["_perFile"][f["file"]]
        keys = {f"{d['kind']}:{d['name']}" for d in per["declarations"]}
        ev = []
        stem = Path(f["file"]).stem.lower()
        if supplied and (stem in recorded or (f["datePrefix"] or "").lower() in recorded):
            ev.append("recorded_in_supplied_preflight")
        if supplied and keys and all(states.get(k) == "declared_and_observed" for k in keys):
            ev.append("all_declared_objects_observed")
        rollout.append({"file": f["file"], "datePrefix": f["datePrefix"], "annotatedNotApplied": f["annotatedNotApplied"],
                        "declaredObjects": len(keys), "evidence": ev, "evidenceFound": bool(ev)})
    counts = {s: sum(1 for v in states.values() if v == s) for s in
              ("declared_and_observed", "declared_not_observed", "observed_not_declared", "dropped_not_observed", "unknown")}
    reg = {k: v for k, v in registry.items() if k != "_perFile"}
    return {"contractVersion": CONTRACT_VERSION, "status": STATUS, "mode": "dry_run", "evidenceBasis": EVIDENCE_BASIS,
            **NEGATIVE_CONTROL, "dbStateLine": HONESTY_TRUE if supplied else HONESTY_FALSE, "dbStateEstablished": supplied,
            "preflight": None if preflight is None else {"origin": preflight["origin"], "capturedAt": preflight.get("capturedAt")},
            "registry": reg, "objectStates": dict(sorted(states.items())), "stateCounts": counts, "rollout": rollout,
            "migrationsWithEvidence": [r["file"] for r in rollout if r["evidenceFound"]],
            "migrationsWithoutEvidence": [r["file"] for r in rollout if not r["evidenceFound"]],
            "ownerGated": ["running the real preflight", "choosing and running any migration", "DB state"]}


def summarize(b: dict[str, Any]) -> str:
    r = b["registry"]
    lines = [f"# Schema and rollout evaluation ({b['status']}, {b['contractVersion']})", "", b["dbStateLine"], "",
             f"Files scanned: {len(r['files'])} ({len(r['annotatedNotAppliedFiles'])} with a header saying the owner has not run them). "
             f"Declared objects: {len(r['objects'])}. Findings: {len(r['findings'])}.", "",
             "| state | objects |", "|---|---|"] + [f"| {k} | {v} |" for k, v in b["stateCounts"].items()]
    by_kind: dict[str, int] = {}
    for fnd in r["findings"]:
        by_kind[fnd["kind"]] = by_kind.get(fnd["kind"], 0) + 1
    lines += ["", "## Findings by kind", ""] + [f"- {k}: {v}" for k, v in sorted(by_kind.items())] or ["- none"]
    lines += ["", f"Migrations with supplied evidence: {len(b['migrationsWithEvidence'])}; without: {len(b['migrationsWithoutEvidence'])}.",
              "", "Owner-gated, not claimed here: " + ", ".join(b["ownerGated"]) + "."]
    return "\n".join(lines) + "\n"


def run(dirs: list[Path], preflight_path: Path | None, out_dir: Path) -> dict[str, Any]:
    """Writes exactly schema_rollout_evaluation.json and schema_rollout_summary.md into out_dir and nothing else."""
    pre = json.loads(Path(preflight_path).read_text(encoding="utf-8")) if preflight_path else None
    bundle = evaluate(build_registry(dirs), pre)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "schema_rollout_evaluation.json").write_bytes((json.dumps(bundle, sort_keys=True, indent=2) + "\n").encode("utf-8"))
    (out_dir / "schema_rollout_summary.md").write_bytes(summarize(bundle).encode("utf-8"))
    return bundle


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) migration registry and preflight evaluator.")
    ap.add_argument("--migrations-dir", action="append", type=Path, help="repo-relative or absolute; repeatable")
    ap.add_argument("--preflight", type=Path, help="schema-rollout-preflight-v1 output; omitted = DB state unknown")
    ap.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    sys.stdout.write(summarize(run(a.migrations_dir or [Path(d) for d in DEFAULT_DIRS], a.preflight, a.out_dir)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
