"""Secrets scan over the current tree (security pass 2, SEC-TASK 3). OFFLINE, read-only.

Scans git-tracked text files for key-shaped strings and reports `path:line  type` ONLY. A matched value is never
printed, logged or returned: findings carry no value field, so nothing downstream can leak it.

Types: stripe_live (sk_live_/rk_live_), razorpay_key (rzp_live_/rzp_test_ + 14 chars), aws_access_key (AKIA...),
private_key_block (-----BEGIN ... PRIVATE KEY-----), supabase_service_role_jwt (JWT whose payload role is
service_role), jwt (any other eyJ.eyJ.sig), high_entropy (quoted/assigned token >= 32 chars, Shannon entropy >= 4.5).

Allowlist: scripts/fixtures/sec_secrets_allowlist.json, each entry {path glob, type, reason}. An entry must say why;
unused entries are reported so the list cannot rot. Usage: python -m scripts.analysis.sec_secrets_scan [--all]
(--all also lists allowlisted hits). Exit 1 when an un-allowlisted finding exists.
"""
from __future__ import annotations

import base64
import fnmatch
import json
import math
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
ALLOWLIST = REPO / "scripts" / "fixtures" / "sec_secrets_allowlist.json"
BINARY_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".pdf", ".zip", ".gz", ".mp4", ".lockb"}
SKIP_FILES = {"package-lock.json"}  # integrity hashes are high-entropy by design

PATTERNS = [
    ("private_key_block", re.compile(r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----")),
    ("stripe_live", re.compile(r"\b[sr]k_live_[0-9A-Za-z]{16,}")),
    ("razorpay_key", re.compile(r"\brzp_(?:live|test)_[0-9A-Za-z]{14}\b")),
    ("aws_access_key", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
]
JWT = re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,}")
CANDIDATE = re.compile(r"""(?:["'`]|[=:]\s*)([A-Za-z0-9+/_\-]{32,}={0,2})(?=["'`\s,;]|$)""")
HEXISH = re.compile(r"^[0-9a-f]+$|^[0-9A-F]+$")  # sha/commit hashes: low info, very common in this repo


def entropy(s: str) -> float:
    n = len(s)
    return -sum(c / n * math.log2(c / n) for c in Counter(s).values())


def jwt_role(token: str) -> str | None:
    try:
        part = token.split(".")[1]
        return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))).get("role")
    except (ValueError, IndexError, AttributeError):
        return None


def scan_text(text: str) -> list[tuple[int, str]]:
    """(line number, type) per finding. One finding per type per line; values are deliberately not returned."""
    out = []
    for no, line in enumerate(text.splitlines(), 1):
        types = [t for t, rx in PATTERNS if rx.search(line)]
        for m in JWT.finditer(line):
            types.append("supabase_service_role_jwt" if jwt_role(m.group(0)) == "service_role" else "jwt")
        if not types:
            for m in CANDIDATE.finditer(line):
                tok = m.group(1)
                if not HEXISH.match(tok) and "/" not in tok.strip("/") and entropy(tok) >= 4.5:
                    types.append("high_entropy")
                    break
        out += [(no, t) for t in dict.fromkeys(types)]
    return out


def tracked_files(root: Path) -> list[str]:
    res = subprocess.run(["git", "ls-files", "-z"], cwd=root, capture_output=True, check=True)
    return [p for p in res.stdout.decode("utf-8").split("\0") if p]


def load_allowlist(path: Path = ALLOWLIST) -> list[dict]:
    entries = json.loads(path.read_text(encoding="utf-8"))["entries"]
    assert all(e.get("reason") for e in entries), "every allowlist entry needs a reason"
    return entries


def allowed(path: str, typ: str, entries: list[dict]) -> dict | None:
    return next((e for e in entries if fnmatch.fnmatch(path, e["path"]) and e["type"] in (typ, "*")), None)


def scan(root: Path = REPO, files: list[str] | None = None, entries: list[dict] | None = None) -> dict:
    entries = load_allowlist() if entries is None else entries
    findings, allowed_hits, used = [], [], set()
    for rel in files if files is not None else tracked_files(root):
        p = root / rel
        if p.suffix.lower() in BINARY_EXT or p.name in SKIP_FILES or not p.is_file():
            continue
        try:
            text = p.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        for no, typ in scan_text(text):
            hit = {"file": rel, "line": no, "type": typ}
            if (e := allowed(rel, typ, entries)) is not None:
                used.add(entries.index(e))
                allowed_hits.append(hit)
            else:
                findings.append(hit)
    unused = [e["path"] + " " + e["type"] for i, e in enumerate(entries) if i not in used]
    return {"findings": findings, "allowlisted": allowed_hits, "unused_allowlist": unused}


def main(argv: list[str]) -> int:
    r = scan()
    for f in r["findings"]:
        print(f"FINDING {f['file']}:{f['line']}  {f['type']}")
    if "--all" in argv:
        for f in r["allowlisted"]:
            print(f"allowed {f['file']}:{f['line']}  {f['type']}")
    for u in r["unused_allowlist"]:
        print(f"unused allowlist entry: {u}")
    print(f"{len(r['findings'])} finding(s), {len(r['allowlisted'])} allowlisted")
    return 1 if r["findings"] else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
