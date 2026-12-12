#!/usr/bin/env python3
"""List src/lib modules that no test file references, ranked for test value.

Reads files as text only. A module counts as "referenced" when any *.test.ts(x)
or *.spec.ts(x) in the repo imports, re-imports or vi.mock()s it (resolved
"@/..." and relative specifiers). Ranked by how many API route files import it,
then by line count. A purity heuristic flags modules that touch network, DB,
env or the framework, so pure ones can be picked for unit tests.

Excluded: src/lib/checklist/**, src/lib/ingestion/**, tests, .d.ts, and any
path listed in --open-pr-files (one path per line, or "number<TAB>path"), e.g.:
  gh pr list --state open --limit 300 --json number,files \
    --jq '.[] | .number as $n | .files[] | "\\($n)\\t\\(.path)"' > open-pr-files.tsv

Usage:
  python scripts/analysis/cov_gap.py [--root REPO] [--open-pr-files FILE] [--format md|json] [--top N]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

EXCLUDED_DIRS = ("src/lib/checklist/", "src/lib/ingestion/")
SPEC = re.compile(r"""(?:from\s+|import\s*\(\s*|require\s*\(\s*|vi\.mock\(\s*|import\s+)["']([^"']+)["']""")
TEST_NAME = re.compile(r"\.(?:test|spec)\.tsx?$")
IMPURE = {
    "supabase": re.compile(r"supabase", re.I),
    "fetch": re.compile(r"\bfetch\s*\("),
    "env": re.compile(r"process\.env|import\.meta\.env"),
    "next": re.compile(r"""["']next/"""),
    "node-io": re.compile(r"""["'](?:node:)?(?:fs|child_process|net|http|https)["']"""),
    "telemetry": re.compile(r"posthog|@sentry", re.I),
    "browser": re.compile(r"\b(?:window|document|localStorage|sessionStorage)\."),
    "clock/random": re.compile(r"\bDate\.now\(\)|\bnew Date\(\)|Math\.random\(\)|crypto\.randomUUID"),
}
EXTS = (".ts", ".tsx", "/index.ts", "/index.tsx", "")


def resolve(spec: str, from_file: Path, root: Path) -> Path | None:
    if spec.startswith("@/"):
        base = root / "src" / spec[2:]
    elif spec.startswith("."):
        base = (from_file.parent / spec).resolve()
    else:
        return None
    for ext in EXTS:
        p = Path(str(base) + ext)
        if p.is_file():
            return p.resolve()
    return None


def specifiers(text: str) -> list[str]:
    return SPEC.findall(text)


def load_open_pr_paths(path: str | None) -> set[str]:
    if not path:
        return set()
    out = set()
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            out.add(line.split("\t")[-1].replace("\\", "/"))
    return out


def purity(text: str) -> list[str]:
    return [name for name, rx in IMPURE.items() if rx.search(text)]


def scan(root: Path, open_pr: set[str]) -> list[dict]:
    root = root.resolve()
    rel = lambda p: p.resolve().relative_to(root).as_posix()  # noqa: E731
    skip_parts = {"node_modules", ".next", ".git"}
    tests = [p for p in root.rglob("*.ts*") if TEST_NAME.search(p.name) and not skip_parts & set(p.parts)]
    referenced: set[Path] = set()
    for t in tests:
        for s in specifiers(t.read_text(encoding="utf-8", errors="replace")):
            r = resolve(s, t, root)
            if r:
                referenced.add(r)

    route_imports: dict[Path, int] = {}
    for route in (root / "src" / "app" / "api").rglob("route.ts*"):
        seen = {resolve(s, route, root) for s in specifiers(route.read_text(encoding="utf-8", errors="replace"))}
        for r in seen - {None}:
            route_imports[r] = route_imports.get(r, 0) + 1

    rows = []
    for mod in sorted((root / "src" / "lib").rglob("*.ts*")):
        r = rel(mod)
        if (TEST_NAME.search(mod.name) or "/__tests__/" in r or r.endswith(".d.ts")
                or r.startswith(EXCLUDED_DIRS) or mod.suffix not in (".ts", ".tsx")):
            continue
        if mod.resolve() in referenced or r in open_pr:
            continue
        text = mod.read_text(encoding="utf-8", errors="replace")
        rows.append({
            "module": r,
            "lines": text.count("\n") + 1,
            "route_imports": route_imports.get(mod.resolve(), 0),
            "impure": purity(text),
            "exports": len(re.findall(r"^export\s", text, re.M)),
        })
    rows.sort(key=lambda x: (-x["route_imports"], -x["lines"], x["module"]))
    return rows


def to_markdown(rows: list[dict]) -> str:
    out = ["| # | module | route imports | lines | exports | pure? (impure signals) |", "|---|---|---|---|---|---|"]
    for n, r in enumerate(rows, 1):
        pure = "yes" if not r["impure"] else "no (" + ", ".join(r["impure"]) + ")"
        out.append(f"| {n} | `{r['module']}` | {r['route_imports']} | {r['lines']} | {r['exports']} | {pure} |")
    return "\n".join(out)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--root", default=str(Path(__file__).resolve().parents[2]))
    ap.add_argument("--open-pr-files")
    ap.add_argument("--format", choices=("md", "json"), default="md")
    ap.add_argument("--top", type=int, default=0, help="limit rows (0 = all)")
    args = ap.parse_args(argv)
    rows = scan(Path(args.root), load_open_pr_paths(args.open_pr_files))
    if args.top:
        rows = rows[: args.top]
    print(json.dumps(rows, indent=2) if args.format == "json" else to_markdown(rows))
    return 0


if __name__ == "__main__":
    sys.exit(main())
