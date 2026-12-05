"""Static route audit (security pass 2, SEC-TASK 1). OFFLINE: reads source text only, never imports or runs a route.

For every src/app/api/**/route.ts and netlify/functions/*.ts handler, detect from the code:
- auth: user session (supabase auth.getUser), admin (isAdmin), signature/token (webhook/unsubscribe/cron secret)
- auth_required: an auth check AND a 401/403 response in the same code, i.e. anonymous callers are rejected
- entitlement: getServerEntitlement
- rate_limited: checkRateLimit / checkSharedRateLimit / rateLimit* helpers
- mutating: exports POST/PUT/PATCH/DELETE (Next) or checks httpMethod for them (Netlify)
- job_columns: columns in string-literal .select(...) calls on job/company tables (all branches, union)
Routes that delegate (`return handleX(req)` / `executeX(...)`) are followed ONE import hop into the helper module.
shortcut: regex over source text, not a TS parser; a guard hidden behind two helper hops is reported as absent. The
test doubles in scripts/fixtures/sec_route_shapes.json pin the shapes it understands.

Usage: python -m scripts.analysis.sec_route_audit [--json]
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]

AUTH_USER = re.compile(r"\bauth\.getUser\(|\bgetUser\(\s*(?:token|jwt|accessToken)?|\brequireUser\w*\(|\bgetAuthenticatedUser\w*\(")
AUTH_ADMIN = re.compile(r"\bisAdmin\w*\(|\brequireAdmin\w*\(|\bverifyAdmin\w*\(")
AUTH_SIGNATURE = re.compile(r"\bverify\w*Signature\w*\(|\bverifyUnsubscribeToken\(|\bCRON_SECRET\b|\btimingSafeEqual\w*\(")
REJECTS = re.compile(r"status(?:Code)?:\s*(?:[^,}\n]*\?\s*\d+\s*:\s*)?40[13]\b|\(\s*40[13]\s*[,)]|\b40[13]\s*\)")
BAD_TOKEN = re.compile(r"status(?:Code)?:\s*400\b")
ENTITLEMENT = re.compile(r"\bgetServerEntitlement\(|\.from\(\s*['\"]subscriptions['\"]\s*\)")  # helper, or inline subscription lookup
RATE_LIMIT = re.compile(r"\bcheck\w*RateLimit\w*\(|\brateLimit\w*\(|\benforceRateLimit\w*\(|\bsharedRateLimit\w*\(")
NEXT_METHODS = re.compile(r"export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD)\b")
NETLIFY_MUTATING = re.compile(r"httpMethod\s*[!=]==?\s*['\"](POST|PUT|PATCH|DELETE)['\"]")
JOB_TABLES = ("jobs", "jobs_public", "job_descriptions", "companies")
SELECT_ON = re.compile(r"\.from\(\s*['\"](\w+)['\"]\s*\)\s*\.select\(\s*(['\"`])([^'\"`]*)\2", re.S)
DELEGATE = re.compile(r"\b(?:return\s+(?:await\s+)?|await\s+)((?:handle|execute)\w*)\(")
IMPORT = re.compile(r"import\s*\{([^}]*)\}\s*from\s*['\"]([^'\"]+)['\"]")


def strip_comments(src: str) -> str:
    src = re.sub(r"/\*[\s\S]*?\*/", "", src)
    return re.sub(r"(?m)^\s*//.*$", "", src)


def resolve_import(spec: str, importer: Path, root: Path) -> Path | None:
    if spec.startswith("@/"):
        base = root / "src" / spec[2:]
    elif spec.startswith("."):
        base = (importer.parent / spec).resolve()
    else:
        return None
    for cand in (base.with_suffix(".ts"), base.with_suffix(".tsx"), base / "index.ts"):
        if cand.exists():
            return cand
    return None


def delegated_sources(src: str, path: Path, root: Path) -> list[tuple[str, str]]:
    """(helper module path, source) for helpers the handler delegates to, one hop."""
    called = set(DELEGATE.findall(src))
    out = []
    for names, spec in IMPORT.findall(src):
        imported = {n.strip().split(" as ")[-1].strip() for n in names.split(",") if n.strip()}
        if imported & called and (target := resolve_import(spec, path, root)):
            out.append((target.relative_to(root).as_posix(), strip_comments(target.read_text(encoding="utf-8"))))
    return out


def classify(src: str, helpers: list[tuple[str, str]] = (), kind: str = "next") -> dict:
    """Pure classifier over route source (+ delegated helper sources). Used by the tests with doubles."""
    own = strip_comments(src)
    text = own + "\n".join(h for _, h in helpers)
    auth = [k for k, rx in (("user", AUTH_USER), ("admin", AUTH_ADMIN), ("signature", AUTH_SIGNATURE)) if rx.search(text)]
    methods = sorted(set(NEXT_METHODS.findall(own))) if kind == "next" else sorted(set(NETLIFY_MUTATING.findall(text))) or ["(any)"]
    columns: dict[str, list[str]] = {}
    for table, _, cols in SELECT_ON.findall(text):
        if table in JOB_TABLES:
            for c in (c.strip() for c in re.split(r",(?![^(]*\))", cols)):
                if c and c not in columns.setdefault(table, []):
                    columns[table].append(c)
    return {
        "methods": methods,
        "mutating": any(m in ("POST", "PUT", "PATCH", "DELETE") for m in methods),
        "auth": auth,
        # a bad signature/token answered with 400 also rejects (unsubscribe links)
        "auth_required": bool(auth) and bool(REJECTS.search(text) or ("signature" in auth and BAD_TOKEN.search(text))),
        "entitlement": bool(ENTITLEMENT.search(text)),
        "rate_limited": bool(RATE_LIMIT.search(text)),
        "reads_job_data": bool(columns) or bool(re.search(r"\bfrom\(\s*(?:targetTable|['\"](?:jobs|jobs_public)['\"])", text)),
        "job_columns": columns,
        "via": [p for p, _ in helpers],
    }


def gaps(r: dict) -> list[tuple[str, str]]:
    """(priority, gap) per route. P1 = mutating with no auth and no rate limit; P2 = needs a look; P3 = hardening."""
    out = []
    if r["mutating"] and not r["auth"]:
        out.append(("P1", "mutating, no auth, no rate limit") if not r["rate_limited"] else ("P2", "mutating, no auth (rate-limited only)"))
    if r["mutating"] and r["auth"] and not r["auth_required"]:
        out.append(("P2", "mutating, auth read but anonymous not rejected"))
    if r["reads_job_data"] and not r["auth_required"] and not r["rate_limited"]:
        out.append(("P3", "public job-data read without rate limit"))
    if not r["rate_limited"] and r["auth"] == ["user"] and r["mutating"]:
        out.append(("P3", "authenticated POST/DELETE without rate limit"))
    return out


def audit(root: Path = REPO) -> list[dict]:
    rows = []
    files = [(p, "next") for p in sorted((root / "src" / "app" / "api").rglob("route.ts"))]
    files += [(p, "netlify") for p in sorted((root / "netlify" / "functions").glob("*.ts")) if not p.name.startswith("_")]
    for path, kind in files:
        src = path.read_text(encoding="utf-8")
        r = classify(src, delegated_sources(strip_comments(src), path, root), kind)
        name = "/api/" + path.parent.relative_to(root / "src" / "app" / "api").as_posix() if kind == "next" else f"netlify:{path.stem}"
        rows.append({"route": name, "file": path.relative_to(root).as_posix(), **r, "gaps": gaps(r)})
    return rows


def render(rows: list[dict]) -> str:
    yn = lambda b: "yes" if b else "**no**"
    lines = ["| route | methods | auth | anon rejected | entitlement | rate-limited | job columns read (static) | gaps |", "|---|---|---|---|---|---|---|---|"]
    for r in rows:
        cols = "; ".join(f"{t}: {', '.join(c)}" for t, c in r["job_columns"].items()) or ("dynamic/none" if r["reads_job_data"] else "-")
        lines.append(f"| `{r['route']}` | {','.join(r['methods'])} | {', '.join(r['auth']) or '**none**'} | {yn(r['auth_required'])} | {yn(r['entitlement'])} | {yn(r['rate_limited'])} | {cols} | {'; '.join(f'{p} {g}' for p, g in r['gaps']) or '-'} |")
    return "\n".join(lines)


def main(argv: list[str]) -> int:
    rows = audit()
    print(json.dumps(rows, indent=1) if "--json" in argv else render(rows))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
