#!/usr/bin/env python3
"""Row 74: static request-orchestration and CPU budget audit of API routes.

Reads src/app/api/**/route.ts and the src/lib/** modules each route imports
directly (one hop, "@/lib/..." only) as TEXT. Nothing is imported or executed.

Per route it reports four heuristic finding kinds:
  loop-await      an `await` inside a for/while/do/forEach body (N+1 risk)
  unbounded-read  a Supabase `.from(...).select(...)` chain with no
                  .limit/.range/.single/.maybeSingle/head:true
  sequential      two adjacent `const x = await ...` statements where the
                  second does not use anything the first bound (Promise.all
                  candidate)
  missing-budget  route file lacks measureRouteBudget(...) and/or
                  withRouteSpan(...) (the pair /api/jobs/search and #957 use)

Every finding carries file:line evidence. These are candidates for a human to
confirm, not proofs: the scanner is line based and does not build an AST.

Usage:
  python scripts/analysis/budget_audit.py [--root REPO] [--format md|json]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import asdict, dataclass
from pathlib import Path

WEIGHTS = {"loop-await": 3, "unbounded-read": 2, "sequential": 1, "missing-budget": 1}

DECL_AWAIT = re.compile(r"^(\s*)(?:const|let|var)\s+([A-Za-z_$][\w$]*|\{[^=]*\}|\[[^=]*\])\s*(?::[^=]+)?=\s*await\b(.*)$")
LOOP_HEAD = re.compile(r"^\s*(?:\}\s*)?(?:for\s*\(|while\s*\(|do\s*\{)|\.forEach\(\s*async\b")
FOR_AWAIT = re.compile(r"\bfor\s+await\s*\(")
RETRY_HINT = re.compile(r"attempt|retr|tries|backoff", re.I)
# Draining a body stream chunk by chunk is inherently sequential, not N+1.
STREAM_READ = re.compile(r"await\s+[\w$.]+\.(?:read|cancel)\(\)")
# Awaits on request-local values: cheap, not worth parallelising.
CHEAP_AWAIT = re.compile(r"\b(?:req|request)\.(?:json|text|formData)\(|^\s*(?:props\.)?params\b|\b(?:cookies|headers)\(\)")
BOUND_CHAIN = re.compile(r"\.(?:limit|range|single|maybeSingle)\(|head:\s*true")
WRITE_CHAIN = re.compile(r"\.(?:insert|update|upsert|delete)\(")
# .in(col, ids) is bounded by the caller's id list, so it is not reported.
INPUT_BOUND = re.compile(r"\.in\(")
FROM_CALL = re.compile(r"(?<![\w$])(?:\.|^\s*)from\(")
LIB_IMPORT = re.compile(r"""from\s+["']@/lib/([^"']+)["']""")


@dataclass
class Finding:
    kind: str
    file: str
    line: int
    detail: str


def _strip(line: str) -> str:
    """Drop single-line string literals and // comments (approximate)."""
    line = re.sub(r'"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\'|`(?:\\.|[^`\\])*`', '""', line)
    return re.sub(r"//.*$", "", line)


def _depth(line: str) -> int:
    s = _strip(line)
    return sum(s.count(c) for c in "({[") - sum(s.count(c) for c in ")}]")


def _statement(lines: list[str], i: int, cap: int = 40) -> tuple[str, int]:
    """Text of the statement starting at lines[i] and the index of its last line."""
    depth, j = 0, i
    while j < len(lines) and j < i + cap:
        depth += _depth(lines[j])
        s = _strip(lines[j]).rstrip()
        nxt = lines[j + 1].lstrip() if j + 1 < len(lines) else ""
        if depth <= 0 and (s.endswith(";") or not nxt.startswith((".", "?", ")", "]"))):
            break
        j += 1
    return "\n".join(lines[i : j + 1]), min(j, len(lines) - 1)


def _bound_names(pattern: str) -> set[str]:
    if pattern[:1] in "{[":
        # `{ a, b: c, ...d }` binds a, c, d; keys followed by ":" are not bindings.
        return set(re.findall(r"\b([A-Za-z_$][\w$]*)\b(?!\s*:)", pattern))
    return {pattern.strip()}


def _is_blank(line: str) -> bool:
    s = line.strip()
    return not s or s.startswith(("//", "/*", "*"))


def find_sequential(lines: list[str], rel: str) -> list[Finding]:
    out: list[Finding] = []
    i = 0
    while i < len(lines):
        m = DECL_AWAIT.match(lines[i])
        if not m:
            i += 1
            continue
        text, end = _statement(lines, i)
        k = end + 1
        while k < len(lines) and _is_blank(lines[k]):
            k += 1
        m2 = DECL_AWAIT.match(lines[k]) if k < len(lines) else None
        if m2 and m2.group(1) == m.group(1):
            text2, _ = _statement(lines, k)
            names = _bound_names(m.group(2))
            uses = any(re.search(r"(?<![\w$.])" + re.escape(n) + r"(?![\w$])", text2.split("=", 1)[1]) for n in names)
            cheap = CHEAP_AWAIT.search(m.group(3)) or CHEAP_AWAIT.search(m2.group(3))
            if not uses and not cheap:
                out.append(Finding("sequential", rel, i + 1,
                                   f"line {k + 1} awaits without using {', '.join(sorted(names))} from line {i + 1}"))
        i = k if k > i else i + 1
    return out


def find_loop_awaits(lines: list[str], rel: str) -> list[Finding]:
    out: list[Finding] = []
    for i, line in enumerate(lines):
        if not LOOP_HEAD.search(line) or FOR_AWAIT.search(line):
            continue
        if line.lstrip().startswith("}") and "while" in line and "do" not in line:
            continue  # `} while (...)` closes a do-loop already scanned
        head, head_end = _statement(lines, i, cap=6) if "{" not in line else (line, i)
        if RETRY_HINT.search(head):
            continue  # bounded retry loops are deliberate
        depth, opened, awaits = 0, False, []
        for j in range(i, min(len(lines), i + 400)):
            depth += _depth(lines[j])
            if "{" in _strip(lines[j]):
                opened = True
            if j > head_end or (j == i and "{" in line):
                body = lines[j] if j > i else line.split("{", 1)[1]
                if re.search(r"\bawait\b", _strip(body)) and not STREAM_READ.search(body):
                    awaits.append(j + 1)
            if opened and depth <= 0 and j > i:
                break
            if not opened and j > head_end:
                break  # brace-less single statement body
        if awaits:
            out.append(Finding("loop-await", rel, i + 1,
                               f"{len(awaits)} await(s) in loop body, first at line {awaits[0]}"))
    # Nested loops: report only the innermost loop for a given await.
    firsts = {}
    for f in out:
        firsts[f.detail.rsplit(" ", 1)[1]] = f  # later (inner) header wins
    return [f for f in out if firsts[f.detail.rsplit(" ", 1)[1]] is f]


def find_unbounded_reads(lines: list[str], rel: str) -> list[Finding]:
    out: list[Finding] = []
    for i, line in enumerate(lines):
        s = _strip(line)
        if not FROM_CALL.search(s) or re.search(r"\b(?:Array|Buffer|Object|storage)\s*\.from\(", s):
            continue
        start = i
        while start > 0 and lines[start].lstrip().startswith(".") and i - start < 6:
            start -= 1
        text, _ = _statement(lines, start)
        if ".select(" not in text or BOUND_CHAIN.search(text) or WRITE_CHAIN.search(text) or INPUT_BOUND.search(text):
            continue
        if "storage" in "".join(lines[max(0, start - 2) : i + 1]):
            continue
        var = re.match(r"\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=", lines[start])
        if var:
            # Query built across statements (`await query.order(...).range(...)` later) counts as bounded.
            # shortcut: any later bounded use within 250 lines counts, even on one branch; upgrade to an AST if that misleads.
            name = re.compile(r"(?<![\w$.])" + re.escape(var.group(1)) + r"(?![\w$])")
            if any(name.search(lines[k]) and BOUND_CHAIN.search(_statement(lines, k)[0])
                   for k in range(i + 1, min(len(lines), i + 250))):
                continue
        table = re.search(r"from\(\s*([^)]+?)\s*\)", line)
        out.append(Finding("unbounded-read", rel, i + 1,
                           f"select on {table.group(1) if table else '?'} with no limit/range/single"))
    return out


def analyze_source(text: str, rel: str) -> list[Finding]:
    lines = text.splitlines()
    return find_loop_awaits(lines, rel) + find_unbounded_reads(lines, rel) + find_sequential(lines, rel)


def budget_findings(text: str, rel: str) -> list[Finding]:
    missing = [w for w in ("measureRouteBudget", "withRouteSpan") if w + "(" not in text]
    if not missing:
        return []
    line = next((n for n, l in enumerate(text.splitlines(), 1) if re.match(r"export\s+(?:async\s+)?(?:function|const)\s+(?:GET|POST|PUT|PATCH|DELETE)\b", l)), 1)
    return [Finding("missing-budget", rel, line, "no " + " / ".join(missing))]


def route_path(rel: str) -> str:
    return "/" + rel.replace("\\", "/").removeprefix("src/app/").removesuffix("/route.ts").removesuffix("/route.tsx")


def resolve_lib(root: Path, spec: str) -> Path | None:
    for cand in (f"{spec}.ts", f"{spec}.tsx", f"{spec}/index.ts", spec):
        p = root / "src" / "lib" / cand
        if p.is_file():
            return p
    return None


def audit(root: Path) -> list[dict]:
    rows = []
    cache: dict[Path, list[Finding]] = {}
    for route in sorted((root / "src" / "app" / "api").rglob("route.ts*")):
        rel = route.relative_to(root).as_posix()
        text = route.read_text(encoding="utf-8", errors="replace")
        findings = analyze_source(text, rel) + budget_findings(text, rel)
        for spec in sorted(set(LIB_IMPORT.findall(text))):
            lib = resolve_lib(root, spec)
            if lib is None:
                continue
            if lib not in cache:
                cache[lib] = analyze_source(lib.read_text(encoding="utf-8", errors="replace"), lib.relative_to(root).as_posix())
            findings += cache[lib]
        score = sum(WEIGHTS[f.kind] for f in findings)
        rows.append({"route": route_path(rel), "file": rel, "score": score, "findings": [asdict(f) for f in findings]})
    rows.sort(key=lambda r: (-r["score"], r["route"]))
    return rows


def to_markdown(rows: list[dict], max_evidence: int = 6) -> str:
    out = ["| # | route | score | loop-await | unbounded-read | sequential | missing-budget | evidence (file:line) |",
           "|---|---|---|---|---|---|---|---|"]
    for n, r in enumerate(rows, 1):
        counts = {k: sum(1 for f in r["findings"] if f["kind"] == k) for k in WEIGHTS}
        ordered = sorted(r["findings"], key=lambda f: -WEIGHTS[f["kind"]])
        ev = ", ".join(f"`{f['file']}:{f['line']}`" for f in ordered[:max_evidence])
        if len(ordered) > max_evidence:
            ev += f" (+{len(ordered) - max_evidence})"
        out.append(f"| {n} | `{r['route']}` | {r['score']} | {counts['loop-await']} | {counts['unbounded-read']} | "
                   f"{counts['sequential']} | {counts['missing-budget']} | {ev or '-'} |")
    return "\n".join(out)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--root", default=str(Path(__file__).resolve().parents[2]))
    ap.add_argument("--format", choices=("md", "json"), default="md")
    args = ap.parse_args(argv)
    rows = audit(Path(args.root))
    print(json.dumps(rows, indent=2) if args.format == "json" else to_markdown(rows))
    return 0


if __name__ == "__main__":
    sys.exit(main())
