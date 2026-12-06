"""Guest field-leak audit (security pass 2, SEC-TASK 5). OFFLINE, static, report only.

For every job/company route an anonymous caller can reach, list the fields of each job-shaped response object
(an object literal with a `title` key) and decide, for a GUEST, whether each field is masked or exposed:
- tier conditions are evaluated in three-valued logic with the guest environment (isPro=false, userId=null,
  isSignedIn=false, ...); anything else (isInactive, hasServiceKey, comparisons, calls) is unknown
- `c ? a : b` picks the branch when c is known for a guest, else BOTH branches count (exposed if either exposes)
- `...(c ? {..} : {..})` spreads are expanded the same way
- objects inside `if (c) { ... }` blocks with c false for a guest are skipped (the Pro-only return)
- a value is masked when it is a constant mask ("", null, [], false, undefined, "Verified Employer", f("")/f(null))
Exposed fields outside GUEST_SET are flagged. shortcut: regex + brace matching, not a TS parser; fields set after
the literal (obj.x = ...) are not seen. Fixture doubles: scripts/fixtures/sec_guest_shapes.json.

Usage: python -m scripts.analysis.sec_guest_leak [--json]
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]

GUEST_ENV = {"isPro": False, "userId": False, "isSignedIn": False, "signedInUserId": False, "user": False, "isAdmin": False,
             "hasPro": False, "isAuthenticated": False, "authenticated": False, "isGuest": True, "isAnonymous": True}
# Guest set per current main: identity/title/location/logo level plus non-identifying listing metadata.
GUEST_SET = {
    "id", "title", "location", "logo", "logo_url", "logoUrl", "companyLogoUrl",
    "category", "role_category", "remote", "is_remote", "remoteScope", "remoteEligibility", "remote_scope",
    "remote_eligibility", "country", "country_code", "type", "job_type", "postedAt", "posted_at", "created_at",
    "firstSeenAt", "first_seen_at", "date", "status", "isExpired", "directSource", "verified", "scoreRevision",
    "applyDestination", "companyGroupId", "tierProvenance",
}
MASK = re.compile(r"""^(?:""|''|``|null|undefined|false|\[\]|\{\}|0|"Verified Employer"|\w+\(\s*(?:""|''|null)\s*\))$""")
JOB_READ = re.compile(r"""\.from\(\s*['"](?:jobs|jobs_public|job_descriptions|companies)['"]|\bfrom\(\s*targetTable\b""")
GUARDED = re.compile(r"\bauth\.getUser\(|\bverifyAdmin\w*\(")
REJECTS = re.compile(r"status(?:Code)?:\s*40[13]\b|\(\s*40[13]\s*[,)]")


def strip_comments(src: str) -> str:
    src = re.sub(r"/\*[\s\S]*?\*/", "", src)
    return re.sub(r"(?m)(^|[^:'\"`])//.*$", r"\1", src)


# ------------------------------------------------------------------ three-valued condition evaluation
TOKEN = re.compile(r"\s*(\|\||&&|!(?!=)|\(|\)|[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*|\S+)")


def evaluate(cond: str, env: dict = GUEST_ENV):
    """True / False / None (unknown) for a guest."""
    toks = [t for t in TOKEN.findall(cond) if t]
    pos = 0

    def peek():
        return toks[pos] if pos < len(toks) else None

    def take():
        nonlocal pos
        pos += 1
        return toks[pos - 1]

    def or_():
        v = and_()
        while peek() == "||":
            take()
            r = and_()
            v = True if (v is True or r is True) else (False if (v is False and r is False) else None)
        return v

    def and_():
        v = unary()
        while peek() == "&&":
            take()
            r = unary()
            v = False if (v is False or r is False) else (True if (v is True and r is True) else None)
        return v

    def unary():
        t = take() if peek() is not None else None
        if t == "!":
            v = unary()
            return None if v is None else not v
        if t == "(":
            v = or_()
            if peek() != ")":
                raise ValueError
            take()
            return v
        if t and re.match(r"[A-Za-z_$]", t):
            if peek() == "(":  # call: unknown, skip its argument list
                depth = 0
                while peek() is not None:
                    x = take()
                    depth += x == "("
                    depth -= x == ")"
                    if depth == 0:
                        break
                return None
            base = re.split(r"\??\.", t)[0]
            if t == "true":
                return True
            if t == "false":
                return False
            v = env.get(base)
            return False if v is False else (v if v is True and base == t else None)
        raise ValueError

    try:
        v = or_()
        return v if pos == len(toks) else None
    except (ValueError, IndexError):
        return None


# ------------------------------------------------------------------ scanning helpers
PAIRS = {"(": ")", "[": "]", "{": "}"}


def skip_string(s: str, i: int) -> int:
    q = s[i]
    i += 1
    while i < len(s) and s[i] != q:
        i += 2 if s[i] == "\\" else 1
    return i


def match_close(s: str, i: int) -> int:
    """Index of the bracket closing s[i]."""
    depth, j = 0, i
    while j < len(s):
        c = s[j]
        if c in "'\"`":
            j = skip_string(s, j)
        elif c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
            if depth == 0:
                return j
        j += 1
    return len(s) - 1


def split_top(s: str, sep: str = ",") -> list[str]:
    parts, depth, start, j = [], 0, 0, 0
    while j < len(s):
        c = s[j]
        if c in "'\"`":
            j = skip_string(s, j)
        elif c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        elif c == sep and depth == 0:
            parts.append(s[start:j])
            start = j + 1
        j += 1
    parts.append(s[start:])
    return [p.strip() for p in parts if p.strip()]


def split_ternary(e: str):
    depth, j, q = 0, 0, None
    while j < len(e):
        c = e[j]
        if c in "'\"`":
            j = skip_string(e, j)
        elif c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        elif depth == 0 and c == "?" and e[j + 1:j + 2] not in (".", "?") and e[j - 1:j] != "?":
            q = j
            break
        j += 1
    if q is None:
        return None
    depth, nest, j = 0, 0, q + 1
    while j < len(e):
        c = e[j]
        if c in "'\"`":
            j = skip_string(e, j)
        elif c in "([{":
            depth += 1
        elif c in ")]}":
            depth -= 1
        elif depth == 0 and c == "?" and e[j + 1:j + 2] not in (".", "?") and e[j - 1:j] != "?":
            nest += 1
        elif depth == 0 and c == ":":
            if nest == 0:
                return e[:q].strip(), e[q + 1:j].strip(), e[j + 1:].strip()
            nest -= 1
        j += 1
    return None


def unparen(e: str) -> str:
    e = e.strip()
    while e.startswith("(") and match_close(e, 0) == len(e) - 1:
        e = e[1:-1].strip()
    return e


DEFS: dict[str, str] = {}  # local `const x = ...;` bodies of the file being audited (one level of substitution)


def local_defs(src: str) -> dict[str, str]:
    out = {}
    for m in re.finditer(r"\b(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*", src):
        rest = src[m.end():]
        expr = split_top(rest + ";", ";")[0] if rest else ""
        out.setdefault(m.group(1), expr)
    return out


def resolve(expr: str, depth: int = 0) -> list[str]:
    """Possible guest values of an expression (branches a guest can reach)."""
    e = unparen(expr)
    if depth < 2 and re.fullmatch(r"[A-Za-z_$][\w$]*", e) and e in DEFS:
        return resolve(DEFS[e], depth + 1)
    t = split_ternary(e)
    if not t:
        return [e]
    c, a, b = t
    v = evaluate(c)
    return resolve(a, depth) if v is True else resolve(b, depth) if v is False else resolve(a, depth) + resolve(b, depth)


def fields_of(body: str) -> dict[str, str]:
    """field -> 'masked' | 'exposed' for a guest, expanding conditional spreads."""
    out: dict[str, str] = {}
    for part in split_top(body):
        if part.startswith("..."):
            for alt in resolve(part[3:]):
                alt = unparen(alt)
                if alt.startswith("{"):
                    for k, v in fields_of(alt[1:match_close(alt, 0)]).items():
                        out[k] = "exposed" if "exposed" in (v, out.get(k)) else v
            continue
        m = re.match(r"""^(?:['"]?)([A-Za-z_$][\w$]*)(?:['"]?)\s*(?::\s*([\s\S]+))?$""", part)
        if not m:
            continue
        key, expr = m.group(1), m.group(2) if m.group(2) is not None else m.group(1)
        exposed = any(not MASK.match(v.strip()) for v in resolve(expr))
        out[key] = "exposed" if exposed or out.get(key) == "exposed" else "masked"
    return out


def guest_dead_ranges(src: str) -> list[tuple[int, int]]:
    dead = []
    for m in re.finditer(r"\bif\s*\(", src):
        close = match_close(src, m.end() - 1)
        rest = src[close + 1:]
        brace = re.match(r"\s*\{", rest)
        if not brace:
            continue
        start = close + 1 + brace.end() - 1
        end = match_close(src, start)
        v = evaluate(src[m.end():close])
        if v is False:
            dead.append((start, end))
        elif v is True and (stmts := split_top(src[start + 1:end], ";")) and re.match(r"return\b", stmts[-1]):
            # guest takes this branch and returns: the rest of the enclosing block is dead for guests
            dead.append((end + 1, enclosing_close(src, m.start())))
    return dead


def enclosing_close(src: str, pos: int) -> int:
    depth, j = 0, pos
    while j > 0:
        j -= 1
        if src[j] == "}":
            depth += 1
        elif src[j] == "{":
            if depth == 0:
                return match_close(src, j)
            depth -= 1
    return len(src) - 1


# Aggregates (radar/stats) carry no title key; any object with a company-name key is audited too.
SENSITIVE_KEY = re.compile(r"^(?:top_?)?compan(?:y|ies)(?:_?names?)?$|^employers?$", re.I)


def job_objects(src: str) -> list[dict[str, str]]:
    """Job-shaped objects (title + id/company/location) and any object carrying a sensitive-looking key."""
    global DEFS
    src = strip_comments(src)
    DEFS = local_defs(src)
    dead = guest_dead_ranges(src)
    objs, i = [], 0
    while (i := src.find("{", i)) != -1:
        if any(a <= i <= b for a, b in dead):
            i += 1
            continue
        end = match_close(src, i)
        body = src[i + 1:end]
        keys = {re.match(r"['\"]?([\w$]+)", p).group(1) for p in split_top(body) if re.match(r"['\"]?[\w$]+['\"]?\s*:", p)}
        if "title" in keys and keys & {"id", "company", "location"}:
            objs.append(fields_of(body))
        elif any(SENSITIVE_KEY.search(k) for k in keys):  # aggregate: only its company-name keys matter
            objs.append({k: v for k, v in fields_of(body).items() if SENSITIVE_KEY.search(k)})
        else:
            i += 1
            continue
        i = end + 1  # nested literals (spread branches) were already expanded by fields_of
    return objs


def audit_source(src: str) -> dict:
    merged: dict[str, str] = {}
    for obj in job_objects(src):
        for k, v in obj.items():
            merged[k] = "exposed" if "exposed" in (v, merged.get(k)) else v
    exposed = sorted(k for k, v in merged.items() if v == "exposed")
    return {
        "exposed": exposed,
        "masked": sorted(k for k, v in merged.items() if v == "masked"),
        "flagged": [k for k in exposed if k not in GUEST_SET],
    }


def audit(root: Path = REPO) -> list[dict]:
    files = sorted((root / "src" / "app" / "api").rglob("route.ts")) + sorted(
        p for p in (root / "netlify" / "functions").glob("*.ts") if not p.name.startswith("_"))
    rows = []
    for p in files:
        src = strip_comments(p.read_text(encoding="utf-8"))
        anon_reachable = not (GUARDED.search(src) and REJECTS.search(src)) or "/jobs/search" in p.as_posix() or "/jobs/recommended" in p.as_posix() or p.stem == "jobs-search"
        if not JOB_READ.search(src) or not anon_reachable:
            continue
        rows.append({"file": p.relative_to(root).as_posix(), **audit_source(src)})
    return rows


def render(rows: list[dict]) -> str:
    out = ["| route file | exposed to guest | masked for guest | flagged (outside guest set) |", "|---|---|---|---|"]
    for r in rows:
        out.append(f"| `{r['file']}` | {', '.join(r['exposed']) or '- (counts/ids only)'} | {', '.join(r['masked']) or '-'} | {', '.join('**' + f + '**' for f in r['flagged']) or 'none'} |")
    return "\n".join(out)


if __name__ == "__main__":
    rows = audit()
    print(json.dumps(rows, indent=1) if "--json" in sys.argv else render(rows))
