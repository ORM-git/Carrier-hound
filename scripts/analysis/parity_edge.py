"""Edge-case corpus runner for the Pack 1-3 evaluators (Pack 4 A-2). OFFLINE.

Runs every evaluator over scripts/fixtures/edge_*.json and PINS what it actually does (output, or the exception it
raises) in scripts/fixtures/edge_results.json. It never fixes an evaluator: a crash or a fabricated value is pinned
as-is and listed as an owner question. The pytest wiring re-runs each evaluator that is present in the checkout and
fails when its behavior on an edge case changes, so a later fix (or regression) is loud.

    python scripts/analysis/parity_edge.py                      # check evaluators present in this checkout
    python scripts/analysis/parity_edge.py --capture --root 20=../row20-cv-wt --root 26=../row26-dx-wt ...
                                                                # pin from checkouts of each evaluator's source
    python scripts/analysis/parity_edge.py --report             # per-evaluator summary of the pinned results

Fixture macros: {"$repeat": "<text>", "times": N} repeats a text, {"$concat": [...]} joins parts (keeps 100KB+
cases small on disk). Output strings over 2000 characters are pinned as {"$len", "$sha256"} and lists over 50 items
as {"$items", "$sha256", "$first"} for the same reason.
"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import tempfile
from datetime import datetime

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "scripts" / "fixtures"
RESULTS = FIXTURES / "edge_results.json"
CATEGORIES = ["unicode_rtl", "null_empty_missing", "dates", "huge_description", "currency_locale", "duplicate_ids"]

TS = {  # evaluator id -> (path, call expression over `m`, `c` (case input), `root`)
    "row20": ("scripts/analysis/canonical-vacancy-evaluator.ts", "m.evaluate(c.rows, c.policy ?? m.DEFAULT_POLICY)"),
    "row30": ("scripts/analysis/employer-fact-provenance.ts", "m.evaluate(c.employers)"),
    "row37": ("scripts/analysis/source-destination-leaks.ts", "m.scan(c.rows, c.denylist ?? m.DEFAULT_DENYLIST)"),
    "row38": ("scripts/analysis/timestamp-freshness-evaluator.ts", "m.evaluateTimestamps(c.rows, c.params)"),
    "row84": ("scripts/analysis/supplemental-fields-evaluator.ts", "m.evaluateJob(c.job, c.mapping ?? {})"),
    "row24": ("scripts/analysis/title-occupation-evaluator.ts",
              'm.evaluateTitle(c.title, m.loadMap(path.join(root, "scripts/analysis/title-occupation-map.v1.json")))'),
    "row34": ("scripts/analysis/employer-alias-agency.ts",
              '({ classify: m.classifyAgency(c.name), resolve: m.resolveAlias(JSON.parse(fs.readFileSync(path.join(root, "data/employer-alias-agency/v1.json"), "utf8")).aliases, c.name) })'),
}
PY = {  # evaluator id -> (path, callable(module, case input))
    "row26": ("scripts/analysis/extract_description.py", lambda m, c: m.evaluate(c.get("description"))),
    "row27": ("scripts/analysis/extract_skills.py", lambda m, c: m.evaluate(c["job"], m.load_table())),
    "row28": ("scripts/analysis/extract_education.py", lambda m, c: m.evaluate(c.get("description"))),
    "row82": ("scripts/analysis/alerts_sources.py", lambda m, c: m.evaluate(c["doc"], m.parse_ts(c["now"]))),
}
SOURCES = {"row20": 1064, "row34": 1065, "row38": 1067, "row30": 1069, "row37": 1070, "row84": 1071, "row24": 1073,
           "row82": 1077, "row26": 1079, "row27": 1082, "row28": 1085}


def expand(v):
    if isinstance(v, dict):
        if set(v) == {"$repeat", "times"}:
            return v["$repeat"] * v["times"]
        if set(v) == {"$concat"}:
            return "".join(expand(x) for x in v["$concat"])
        return {k: expand(x) for k, x in v.items()}
    if isinstance(v, list):
        return [expand(x) for x in v]
    return v


def shrink(v):
    if isinstance(v, str) and len(v) > 2000:
        return {"$len": len(v), "$sha256": hashlib.sha256(v.encode("utf-8", "surrogatepass")).hexdigest()}
    if isinstance(v, dict):
        return {k: shrink(x) for k, x in v.items()}
    if isinstance(v, list):
        if len(v) > 50:  # pin long lists by size, hash and first item
            return {"$items": len(v), "$sha256": hashlib.sha256(json.dumps(v, ensure_ascii=False, sort_keys=True, default=str).encode()).hexdigest(), "$first": shrink(v[0])}
        return [shrink(x) for x in v]
    if isinstance(v, datetime):
        return v.isoformat()
    if isinstance(v, float) and v.is_integer():
        return int(v)  # JSON numbers compare as JS holds them
    return v


def load_cases() -> list[dict]:
    cases = []
    for cat in CATEGORIES:
        doc = json.loads((FIXTURES / f"edge_{cat}.json").read_text(encoding="utf-8"))
        for c in doc["cases"]:
            cases.append({**c, "category": cat, "input": expand(c["input"])})
    ids = [c["id"] for c in cases]
    dup = {i for i in ids if ids.count(i) > 1}
    if dup:
        raise ValueError(f"duplicate edge case ids: {sorted(dup)}")
    return cases


def tsx_bin(root: pathlib.Path) -> pathlib.Path | None:
    if os.environ.get("PARITY_TSX"):
        return pathlib.Path(os.environ["PARITY_TSX"])
    for base in (root, ROOT):
        for name in ("tsx.cmd", "tsx"):
            if (base / "node_modules" / ".bin" / name).exists():
                return base / "node_modules" / ".bin" / name
    return None


def run_ts(ev: str, root: pathlib.Path, cases: list[dict]) -> dict:
    rel, call = TS[ev]
    driver = (
        'import fs from "node:fs"; import path from "node:path"; import { pathToFileURL } from "node:url";\n'
        "const root = process.env.EDGE_ROOT!;\n"
        f"const m = await import(pathToFileURL(path.join(root, {json.dumps(rel)})).href);\n"
        'const cases = JSON.parse(fs.readFileSync(process.env.EDGE_CASES!, "utf8"));\n'
        "const res: Record<string, unknown> = {};\n"
        "for (const k of Object.keys(cases)) { const c = cases[k];\n"
        f"  try {{ res[k] = {{ outcome: \"ok\", output: {call} }}; }}\n"
        "  catch (e: any) { res[k] = { outcome: \"error\", error: `${e?.name ?? \"Error\"}: ${e?.message ?? e}` }; } }\n"
        'fs.writeFileSync(process.env.EDGE_OUT!, JSON.stringify(res));\n'
    )
    with tempfile.TemporaryDirectory() as tmp:
        t = pathlib.Path(tmp)
        (t / "driver.mts").write_text(driver, encoding="utf-8")
        (t / "cases.json").write_text(json.dumps({c["id"]: c["input"] for c in cases}, ensure_ascii=False), encoding="utf-8")
        env = {**os.environ, "TZ": "UTC", "EDGE_ROOT": str(root), "EDGE_CASES": str(t / "cases.json"), "EDGE_OUT": str(t / "out.json")}
        p = subprocess.run([str(tsx_bin(root)), "--tsconfig", str(root / "tsconfig.json"), str(t / "driver.mts")],
                           cwd=str(root), env=env, capture_output=True, text=True, encoding="utf-8", timeout=600)
        if p.returncode != 0:
            raise RuntimeError(f"{ev} driver failed:\n{p.stderr[-3000:]}")
        return json.loads((t / "out.json").read_text(encoding="utf-8"))


def run_py(ev: str, root: pathlib.Path, cases: list[dict]) -> dict:
    rel, call = PY[ev]
    spec = importlib.util.spec_from_file_location(f"edge_{ev}_{abs(hash(str(root)))}", root / rel)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    out = {}
    for c in cases:
        try:
            out[c["id"]] = {"outcome": "ok", "output": call(mod, c["input"])}
        except Exception as e:  # pinned, never fixed here
            out[c["id"]] = {"outcome": "error", "error": f"{type(e).__name__}: {e}"}
    return out


def run(ev: str, root: pathlib.Path, cases: list[dict]) -> dict:
    mine = [c for c in cases if c["evaluator"] == ev]
    raw = run_ts(ev, root, mine) if ev in TS else run_py(ev, root, mine)
    return {k: shrink(json.loads(json.dumps(v, default=shrink, ensure_ascii=False))) for k, v in raw.items()}


def present(ev: str, root: pathlib.Path = ROOT) -> bool:
    rel = (TS.get(ev) or PY[ev])[0]
    return (root / rel).exists() and (ev in PY or tsx_bin(root) is not None)


def check(ev: str, root: pathlib.Path = ROOT) -> list[str]:
    """Case ids whose behavior differs from the pin (empty = unchanged)."""
    pinned = json.loads(RESULTS.read_text(encoding="utf-8"))["results"]
    live = run(ev, root, load_cases())
    return [k for k, v in live.items() if pinned.get(k, {}).get("result") != v]


def capture(roots: dict[str, pathlib.Path]) -> None:
    cases = load_cases()
    results = {}
    for ev, root in roots.items():
        head = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
        for k, v in run(ev, root, cases).items():
            c = next(x for x in cases if x["id"] == k)
            results[k] = {"evaluator": ev, "category": c["category"], "source": {"pr": SOURCES[ev], "head": head}, "result": v}
    missing = sorted({c["evaluator"] for c in cases} - set(roots))
    if missing:
        raise SystemExit(f"no --root given for: {missing}")
    doc = {"note": "Pinned ACTUAL behavior of each evaluator on the edge corpus (Pack 4 A-2). Crashes and fabricated "
                   "values are pinned, not fixed; see the PR description for the owner questions.",
           "results": dict(sorted(results.items()))}
    RESULTS.write_text(json.dumps(doc, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")


def report() -> dict:
    pinned = json.loads(RESULTS.read_text(encoding="utf-8"))["results"]
    out: dict[str, dict] = {}
    for k, v in pinned.items():
        r = out.setdefault(v["evaluator"], {"cases": 0, "ok": 0, "error": []})
        r["cases"] += 1
        if v["result"]["outcome"] == "ok":
            r["ok"] += 1
        else:
            r["error"].append(f"{k}: {v['result']['error'][:120]}")
    return dict(sorted(out.items()))


def main(argv: list[str]) -> int:
    if "--capture" in argv:
        roots = {}
        for i, a in enumerate(argv):
            if a == "--root":
                key, path = argv[i + 1].split("=", 1)
                roots[f"row{key}"] = pathlib.Path(path).resolve()
        capture(roots)
        print(f"pinned {RESULTS.relative_to(ROOT)}")
        return 0
    if "--report" in argv:
        print(json.dumps(report(), indent=1, ensure_ascii=False))
        return 0
    bad = 0
    for ev in list(TS) + list(PY):
        if not present(ev):
            print(f"{ev}: skipped (evaluator not in this checkout)")
            continue
        diff = check(ev)
        print(f"{ev}: {'unchanged' if not diff else 'CHANGED: ' + ', '.join(diff)}")
        bad += bool(diff)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main(sys.argv[1:]))
