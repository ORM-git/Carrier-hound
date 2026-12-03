"""TS <-> Python parity harness for the Pack 1-3 TypeScript evaluators. OFFLINE.

For each TS evaluator (rows 20, 30, 37, 84, 24, 34, 38) this file holds a Python re-implementation of its CHECK
LOGIC (same rules, same thresholds). Each one is run over the inputs the TS evaluator saw and must reproduce the TS
output exactly. Two modes:

  * pinned (always, CI): scripts/fixtures/parity_<row>.json holds the inputs and the TS output, captured from the
    evaluator's source commit (recorded in the file). Python must equal it.
  * live (when the TS evaluator file exists in the checkout and node_modules/.bin/tsx is present): re-run the TS
    evaluator and require it to still equal the pinned output, so drift on either side fails.

    python scripts/analysis/parity_check.py                       # check every row (pinned + live where possible)
    python scripts/analysis/parity_check.py --capture 20 --ts-root ../row20-cv-wt --pr 1064
                                                                  # (re)pin a row from a checkout of its TS source

JS semantics that matter are emulated explicitly (Math.round, Date.parse ISO forms, String(number), JSON.stringify,
JS whitespace for \\s and trim, ASCII \\b/\\w without the u flag, ICU-like localeCompare). Where an emulation is
knowingly partial it says so; the edge-case corpus (Pack 4 A-2) is where such gaps surface.
Design note: docs/parity-harness.md.
"""
from __future__ import annotations

import difflib
import hashlib
import json
import math
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import unicodedata
import urllib.parse
from datetime import datetime, timedelta, timezone

ROOT = pathlib.Path(__file__).resolve().parents[2]
FIXTURES = ROOT / "scripts" / "fixtures"
ROWS = ["20", "30", "37", "84", "24", "34", "38"]

# ---------------------------------------------------------------- JS semantics helpers
JS_WS = "\t\n\u000b\u000c\r    -     　﻿"
S = f"[{JS_WS}]"  # JS \s
JS_WS_CHARS = "\t\n\u000b\u000c\r   " + "".join(chr(c) for c in range(0x2000, 0x200b)) + "    　﻿"


def js_trim(s: str) -> str:
    return s.strip(JS_WS_CHARS)


def js_round(x: float) -> int:
    return math.floor(x + 0.5)


def js_num(x):
    """A JSON number as JS holds it: integral floats become ints (1.0 -> 1)."""
    return int(x) if isinstance(x, float) and x.is_integer() and abs(x) < 2**53 else x


def js_string(v) -> str:
    """String(v) for JSON-ish values."""
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, float):
        if math.isnan(v):
            return "NaN"
        v = js_num(v)
        if isinstance(v, float):
            return repr(v)
    if isinstance(v, (list, tuple)):
        return ",".join("" if x is None else js_string(x) for x in v)
    if isinstance(v, dict):
        return "[object Object]"
    return str(v)


def _jsonable(v):
    if isinstance(v, float):
        return js_num(v)
    if isinstance(v, list):
        return [_jsonable(x) for x in v]
    if isinstance(v, dict):
        return {k: _jsonable(x) for k, x in v.items()}
    return v


def js_json(v) -> str:
    """JSON.stringify(v) (no spacing, non-ASCII kept)."""
    return json.dumps(_jsonable(v), ensure_ascii=False, separators=(",", ":"))


def js_truthy(v) -> bool:
    if v is None or v is False:
        return False
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return v != 0 and not (isinstance(v, float) and math.isnan(v))
    if isinstance(v, str):
        return v != ""
    return True  # objects and arrays, even empty, are truthy in JS


def is_str(v) -> bool:
    """The evaluators' `str` guard: typeof string && trim().length > 0."""
    return isinstance(v, str) and len(js_trim(v)) > 0


_ISO = re.compile(r"^([+-]\d{6}|\d{4})(?:-(\d{2})(?:-(\d{2}))?)?"
                  r"(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})?)?$")


def js_date_parse(s) -> float:
    """Date.parse for the ISO-8601 forms V8 accepts. Returns ms since epoch, or NaN.
    shortcut: V8 also accepts legacy forms ("Dec 3 2026", RFC 2822); those return NaN here. Date-time without an
    offset is local time in JS; the harness pins TZ=UTC for TS, so it is UTC here. Upgrade if a corpus uses them."""
    if not isinstance(s, str):
        return math.nan
    m = _ISO.match(s)
    if not m:
        return math.nan
    y, mo, d, hh, mi, ss, frac, tz = m.groups()
    year, month, day = int(y), int(mo or 1), int(d or 1)
    if not (1 <= month <= 12 and 1 <= day <= 31):
        return math.nan
    h, mn, sec = int(hh or 0), int(mi or 0), int(ss or 0)
    if h > 24 or mn > 59 or sec > 59 or (h == 24 and (mn or sec or (frac and int(frac)))):
        return math.nan
    ms = int((frac or "0")[:3].ljust(3, "0"))
    try:
        base = datetime(year, month, 1, tzinfo=timezone.utc)
    except ValueError:
        return math.nan
    dt = base + timedelta(days=day - 1, hours=h, minutes=mn, seconds=sec, milliseconds=ms)  # V8 rolls Feb 30 over
    if tz and tz != "Z":
        sign = 1 if tz[0] == "+" else -1
        dt -= sign * timedelta(hours=int(tz[1:3]), minutes=int(tz[4:6]))
    return (dt - datetime(1970, 1, 1, tzinfo=timezone.utc)) / timedelta(milliseconds=1)


# ICU root collation, approximated: ignorable-ish punctuation < symbols < digits < letters; case/accents tie-break.
_PUNCT_ORDER = " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$"


def _collate_key(s: str):
    primary, tertiary = [], []
    for ch in s:
        base = unicodedata.normalize("NFD", ch)[0]
        if base.isspace() or base in _PUNCT_ORDER:
            primary.append((0, _PUNCT_ORDER.find(base) if base in _PUNCT_ORDER else 0, ""))
        elif base.isdigit():
            primary.append((1, int(base) if base.isascii() else ord(base), ""))
        elif base.isalpha():
            primary.append((2, 0, base.lower()))
        else:
            primary.append((0, 100 + ord(base), ""))
        tertiary.append((len(unicodedata.normalize("NFD", ch)), 0 if ch == ch.lower() else 1))
    return (primary, tertiary, s)


def locale_compare_key(s: str):
    """Sort key for String.prototype.localeCompare (ICU root). shortcut: approximation; exact for ASCII names."""
    return _collate_key(s)


def utf8_len(s: str) -> int:
    return len(s.encode("utf-8", "surrogatepass"))


# ---------------------------------------------------------------- shared TS helpers re-implemented
WHITESPACE = re.compile(r"[ \t\n\r\f\v\u0085   -     　]+")
COMPANY_SUFFIX = re.compile(r"(?<!\w)(inc|llc|ltd|corp|corporation|limited|pvt|private|gmbh|plc|co)\.?(?!\w)", re.I)  # \w ~ [\p{L}\p{N}_]


def _fold_specials(t: str) -> str:
    t = t.replace("İ", "i").replace("i̇", "i").replace("ς", "σ")
    return t


def clean_title(title) -> str:
    """src/lib/jobs/highVolumeEnrichment.ts cleanTitle."""
    if not title or not isinstance(title, str):
        return ""
    t = _fold_specials(unicodedata.normalize("NFKC", title).lower()).replace("ß", "ss").replace("\u0085", " ")
    return WHITESPACE.sub(" ", t).strip(" ")


def clean_company(company) -> str:
    """src/lib/jobs/highVolumeEnrichment.ts cleanCompany."""
    if not company or not isinstance(company, str):
        return ""
    c = _fold_specials(unicodedata.normalize("NFKC", company).lower()).replace("ß", "ss").replace("\u0085", " ")
    c = COMPANY_SUFFIX.sub(" ", c)
    return WHITESPACE.sub(" ", c).strip(" ")


def normalize_title(title) -> dict:
    """src/lib/jobs/titleOccupation.ts normalizeTitle (no u flag: \\w is ASCII, \\s is JS whitespace)."""
    t = clean_title(title)
    t = re.sub(r"[ -⁯⸀-⹿　-〿]+", " ", t)
    t = re.sub(rf"[^A-Za-z0-9_À-￿+#.{JS_WS}-]+|_+", " ", t)
    tokens = [x for x in (re.sub(r"^-+|-+$", "", re.sub(r"\.+$", "", w)) for w in re.split(rf"{S}+", t)) if x]
    return {"normalized": " ".join(tokens) if tokens else None, "tokens": tokens}


_ENTITIES = {"amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'", "nbsp": " ", "ensp": " ", "emsp": " ",
             "thinsp": " ", "ndash": "–", "mdash": "—", "lsquo": "‘", "rsquo": "’",
             "ldquo": "“", "rdquo": "”", "bull": "•", "middot": "·", "hellip": "…",
             "copy": "©", "reg": "®"}


def _entity(m: re.Match) -> str:
    key = m.group(1)
    if not key.startswith("#"):
        return _ENTITIES.get(key.lower(), m.group(0))
    hexa = len(key) > 1 and key[1].lower() == "x"
    try:
        code = int(key[2:] if hexa else key[1:], 16 if hexa else 10)
    except ValueError:
        return "�"
    if code <= 0 or code > 0x10FFFF or 0xD800 <= code <= 0xDFFF:
        return "�"
    return chr(code)


def strip_html_and_executable_markup(text) -> str:
    """src/lib/security/xss.ts stripHtmlAndExecutableMarkup."""
    if not text or not isinstance(text, str):
        return ""
    t = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    for tag in ("script", "style", "iframe", "object"):
        t = re.sub(rf"<{tag}\b[^>]*>[\s\S]*?</{tag}>", "", t, flags=re.I)
    t = re.sub(r"<embed\b[^>]*>", "", t, flags=re.I)
    t = re.sub(r"</?[a-zA-Z!/?][^>]*>", "", t)
    t = re.sub(rf"\bon[a-z]{{2,}}{S}*={S}*(?:\"[^\"]*\"|'[^']*'|[^{JS_WS}>]+)", "", t, flags=re.I | re.A)
    t = re.sub(rf"(?:javascript|vbscript|data{S}*:{S}*text/html){S}*:[^{JS_WS}\"'<>)]*", "", t, flags=re.I)
    return t


def job_description_text(text, preserve_blocks: bool = False) -> str:
    """src/lib/jobs/descriptionText.ts jobDescriptionText."""
    if not isinstance(text, str):
        return ""
    for _ in range(3):
        decoded = re.sub(r"&(#x[0-9a-f]+|#\d+|[a-z]+);", _entity, text, flags=re.I)
        if decoded == text:
            break
        text = decoded
    if preserve_blocks:
        text = re.sub(r"<(script|style|iframe|object)\b[^>]*>[\s\S]*?</\1>", "", text, flags=re.I)
        text = re.sub(r"<li\b[^>]*>", "\n• ", text, flags=re.I)
        text = re.sub(r"<br\s*/?>|</?(?:p|div|h[1-6]|ul|ol|section)\b[^>]*>", "\n", text, flags=re.I)
        text = re.sub(r"</li>", "\n", text, flags=re.I)
    return js_trim(strip_html_and_executable_markup(text).replace(" ", " "))


_DS_HEADINGS = {
    "responsibilities": r"^(?:(?:(?:key|your|main) )?(?:responsibilities|duties)|what you(?:'|’)ll do)$",
    "requirements": r"^(?:(?:required|minimum|basic|essential) )?(?:qualifications|requirements)$",
    "preferred": r"^(?:preferred|desired|nice.to.have) (?:qualifications|requirements|skills)$",
    "benefits": r"^(?:(?:(?:employee|our) )?(?:benefits|perks)|what we offer)$",
    "education": r"^(?:education(?: requirements)?|educational qualifications)$",
    "languages": r"^(?:languages|language requirements)$",
}
_DS_BULLET = re.compile(rf"^{S}*(?:[-*•●▪◦]|\d+[.)]){S}+(.+)$", re.A)


def _heading_text(line: str) -> str:
    h = re.sub(rf"^#{{1,6}}{S}*", "", line)
    h = re.sub(r"^\*\*|\*\*$", "", h)
    return js_trim(re.sub(r":$", "", h))


def description_sections(description) -> dict:
    """src/lib/jobs/descriptionSections.ts extendedDescriptionSections."""
    result = {k: [] for k in _DS_HEADINGS}
    section = None
    for raw in re.split(r"\r?\n", job_description_text(description, True)):
        line = js_trim(raw)
        if not line:
            continue
        h = _heading_text(line)
        found = next((k for k, r in _DS_HEADINGS.items() if re.search(r, h, re.I)), None)
        if found:
            section = found
            continue
        m = _DS_BULLET.match(line)
        item = js_trim(m.group(1)) if m else None
        if section and item:
            if item not in result[section]:
                result[section].append(item)
        else:
            section = None
    return result


# ---------------------------------------------------------------- row 38: timestamp freshness
TS_FIELDS = ["posted_at", "created_at", "first_seen_at", "discovered_at", "last_seen_at", "expires_at"]
VIOLATIONS38 = ["unparseable_timestamp", "future_timestamp", "missing_first_seen", "last_seen_before_first_seen",
                "posted_after_first_seen", "created_after_last_seen", "suspected_stamped_posted_at",
                "missing_last_seen_while_listed", "stale_but_listed", "expired_but_listed"]


def evaluate_timestamps(rows, p) -> dict:
    res = {"status": "ok", "rows": [], "counts": {v: 0 for v in VIOLATIONS38}, "clean": 0}
    now = js_date_parse(js_string(p.get("now")) if isinstance(p, dict) else "undefined")
    sah = p.get("staleAfterHours") if isinstance(p, dict) else None
    tol = p.get("stampToleranceSeconds") if isinstance(p, dict) else None
    num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
    if math.isnan(now) or not num(sah) or not sah > 0 or not num(tol) or tol < 0:
        return {**res, "status": "invalid", "reason": "params need now (ISO), staleAfterHours > 0, stampToleranceSeconds >= 0; no defaults"}
    if not isinstance(rows, list):
        return {**res, "status": "invalid", "reason": "rows must be an array"}
    for r in rows:
        r = r if isinstance(r, dict) else {}
        v = []
        add = lambda kind, detail: v.append({"kind": kind, "detail": detail})
        t = {}
        for f in TS_FIELDS:
            raw = r.get(f)
            if raw is None or raw == "":
                continue
            ms = js_date_parse(raw) if isinstance(raw, str) else math.nan
            if math.isnan(ms):
                add("unparseable_timestamp", f"{f}={js_json(raw)}")
                continue
            t[f] = ms
            if f != "expires_at" and ms > now:
                add("future_timestamp", f"{f}={raw} is after now")
        listed = r.get("is_active") is True and r.get("status") == "active"
        if "first_seen_at" not in t:
            add("missing_first_seen", "first_seen_at not stated")
        if "first_seen_at" in t and "last_seen_at" in t and t["last_seen_at"] < t["first_seen_at"]:
            add("last_seen_before_first_seen", f"{js_string(r.get('last_seen_at'))} < {js_string(r.get('first_seen_at'))}")
        if "posted_at" in t and "first_seen_at" in t:
            d = (t["posted_at"] - t["first_seen_at"]) / 1000
            if abs(d) <= tol:
                add("suspected_stamped_posted_at", f"posted_at within {js_string(tol)}s of first_seen_at")
            elif d > 0:
                add("posted_after_first_seen", f"posted_at is {js_round(d)}s after first_seen_at")
        if "created_at" in t and "last_seen_at" in t and t["created_at"] > t["last_seen_at"]:
            add("created_after_last_seen", f"{js_string(r.get('created_at'))} > {js_string(r.get('last_seen_at'))}")
        if listed and "last_seen_at" not in t:
            add("missing_last_seen_while_listed", "active row with no last_seen_at")
        if listed and "last_seen_at" in t and now - t["last_seen_at"] > sah * 3600e3:
            add("stale_but_listed", f"not seen for {js_round((now - t['last_seen_at']) / 3600e3)}h > {js_string(sah)}h")
        if listed and "expires_at" in t and t["expires_at"] <= now:
            add("expired_but_listed", f"expires_at {js_string(r.get('expires_at'))} <= now")
        res["rows"].append({"id": js_string(r.get("id") if r.get("id") is not None else ""), "violations": v})
        for x in v:
            res["counts"][x["kind"]] += 1
        if not v:
            res["clean"] += 1
    return res


def py_row38(inputs: dict) -> dict:
    return {"synthetic": evaluate_timestamps(inputs["rows"], inputs["params"])}


# ---------------------------------------------------------------- row 37: source/destination leaks
DEST_FIELDS = ["title", "company", "location", "description"]
_W37 = "0-9a-zÀ-￿"


def _token_re(t: str) -> re.Pattern:
    body = re.escape(t).replace("\\ ", f"{S}+")
    return re.compile(rf"(^|[^{_W37}]){body}(?=$|[^{_W37}])", re.I)


def opaque_slug(s) -> bool:
    return isinstance(s, str) and bool(re.match(r"^[a-z0-9_-]{3,}$", s, re.I)) and bool(re.search(r"[0-9_-]", s))


def scan_row(row: dict, deny: dict) -> list:
    out = []
    for field in DEST_FIELDS:
        text = row.get(field)
        if not isinstance(text, str) or not text:
            continue
        lower = text.lower()
        out += [{"id": row["id"], "field": field, "kind": "url_fragment", "token": f} for f in deny["urlFragments"] if f.lower() in lower]
        out += [{"id": row["id"], "field": field, "kind": "vendor_name", "token": v} for v in deny["vendorNames"] if _token_re(v).search(text)]
        if opaque_slug(row.get("board")) and _token_re(row["board"]).search(text):
            out.append({"id": row["id"], "field": field, "kind": "board_slug", "token": row["board"]})
    return out


def scan(rows: list, deny: dict) -> dict:
    leaks = [l for r in rows for l in scan_row(r, deny)]
    return {"rows": len(rows), "rowsWithLeak": len({l["id"] for l in leaks}), "leaks": leaks,
            "byField": {f: sum(1 for l in leaks if l["field"] == f) for f in DEST_FIELDS}}


def py_row37(inputs: dict) -> dict:
    return {name: scan(rows, inputs["denylist"]) for name, rows in inputs["corpora"].items()}


# ---------------------------------------------------------------- row 30: employer fact provenance
FLAGS30 = ["missing_provenance", "incomplete_provenance", "no_source_field", "unregistered_fact_key",
           "dangling_source_field", "source_field_not_in_snapshot", "value_not_stated_by_source", "orphan_provenance"]


def _url_href(t: str):
    """new URL(t).href for http(s) URLs. shortcut: no IDN/percent-encoding normalization; None when URL() would throw."""
    p = urllib.parse.urlsplit(t)
    if not p.hostname:
        return None
    host = p.hostname
    port = p.port
    default = {"http": 80, "https": 443}.get(p.scheme.lower())
    netloc = (p.netloc.rsplit("@", 1)[0] + "@" if "@" in p.netloc else "") + host + (f":{port}" if port and port != default else "")
    path = p.path or "/"
    return f"{p.scheme.lower()}://{netloc}{path}" + (f"?{p.query}" if p.query else "") + (f"#{p.fragment}" if p.fragment else "")


def _norm30(s: str) -> str:
    t = js_trim(unicodedata.normalize("NFKC", s))
    if re.match(r"^https?://", t, re.I):
        href = _url_href(t)
        if href is not None:
            return href.lower()
    return re.sub(f"{S}+", " ", t.lower())


def resolve_snapshot_field(snapshot: dict, field: str):
    if field == "html:meta[name=description]":
        md = snapshot.get("metaDescription")
        return [md] if is_str(md) else None
    m = re.match(r"^jsonld:Organization\.(\w+)$", field, re.A)
    if not m:
        return None
    org = next((o for o in snapshot.get("jsonld", []) if "Organization" in (o.get("@type") if isinstance(o.get("@type"), list) else [o.get("@type")])), None)
    v = org.get(m.group(1)) if org else None
    if v is None or v == "":
        return None
    if isinstance(v, list):
        return [x for x in v if is_str(x)]
    if isinstance(v, dict):
        if isinstance(v.get("value"), (int, float)) and not isinstance(v.get("value"), bool):
            return [js_string(v["value"])]
        return [", ".join(v[k] for k in v if not k.startswith("@") and is_str(v[k]))]
    return [js_string(v)]


def evaluate30(employers: list, source_fields: dict) -> dict:
    r = {"facts": 0, "verified": 0, "snapshotChecked": 0, "findings": [], "counts": {f: 0 for f in FLAGS30}}

    def flag(eid, key, f, reason):
        r["findings"].append({"employerId": eid, "factKey": key, "flag": f, "reason": reason})
        r["counts"][f] += 1

    for e in employers:
        facts = e["facts"]
        for p in e["provenance"]:
            if not js_truthy(facts.get(p["factKey"])):
                flag(e["employerId"], p["factKey"], "orphan_provenance", "provenance names a fact the employer does not have")
        for key, fact in facts.items():
            r["facts"] += 1
            before = len(r["findings"])
            p = next((x for x in e["provenance"] if x["factKey"] == key), None)
            if key not in source_fields:
                flag(e["employerId"], key, "unregistered_fact_key", f'no extractor defines fact "{key}"')
            if not p:
                flag(e["employerId"], key, "missing_provenance", "no provenance record")
                continue
            gaps = [k for k in ("sourceUrl", "sourceKind", "retrievedAt") if not is_str(p.get(k))]
            if gaps:
                flag(e["employerId"], key, "incomplete_provenance", f"missing {', '.join(gaps)}")
            known = source_fields.get(key, [])
            sf = p.get("sourceField")
            snap = e.get("snapshot")
            if not is_str(sf):
                flag(e["employerId"], key, "no_source_field", "provenance names no source field (page-level only)")
            elif sf not in known:
                flag(e["employerId"], key, "dangling_source_field",
                     f'"{sf}" is not a field any extractor reads for {key}' if known else f"no source field exists for {key} in this repo")
            elif snap and snap.get("url") == p.get("sourceUrl") and not sf.startswith("wikidata:"):
                r["snapshotChecked"] += 1
                stated = resolve_snapshot_field(snap, sf)
                if stated is None:
                    flag(e["employerId"], key, "source_field_not_in_snapshot", f"{sf} is absent from {js_string(p.get('sourceUrl'))}")
                elif not any(_norm30(s) == _norm30(fact["value"]) or (key == "founded_year" and _norm30(s).startswith(_norm30(fact["value"]))) for s in stated):
                    flag(e["employerId"], key, "value_not_stated_by_source", f"source states {js_json(stated)}, fact is {js_json(fact['value'])}")
            if len(r["findings"]) == before:
                r["verified"] += 1
    return r


def py_row30(inputs: dict) -> dict:
    return {name: evaluate30(corpus, inputs["sourceFields"]) for name, corpus in inputs["corpora"].items()}


# ---------------------------------------------------------------- row 20: canonical vacancy
def shingles(text: str) -> set:
    t = unicodedata.normalize("NFKC", re.sub(r"<[^>]*>", " ", text)).lower()
    words = [w for w in re.split(r"[^0-9a-zÀ-￿]+", t) if w]
    return {" ".join(words[i:i + 3]) for i in range(len(words) - 2)}


def jaccard(a: set, b: set) -> float:
    if not a or not b:
        return 0
    inter = len(a & b)
    return inter / (len(a) + len(b) - inter)


def _frame(parts) -> str:
    return "|".join(f"{utf8_len(p)}:{p}" for p in parts)


def key_of(r: dict, p: dict):
    if not is_str(r.get("id")) or not is_str(r.get("source")) or not is_str(r.get("source_job_id")):
        return {"reason": "missing_identity"}
    title = clean_title(r.get("title"))
    if not title:
        return {"reason": "missing_title"}
    name = clean_company(r.get("company"))
    if is_str(r.get("company_id")):
        employer = f"id:{js_trim(r['company_id'])}"
    elif name:
        employer = f"name:{clean_company(p['employerAliases'].get(name, name))}"
    else:
        employer = ""
    if not employer:
        return {"reason": "missing_employer"}
    cc = js_trim(r["country_code"]).upper() if is_str(r.get("country_code")) else ""
    bucket = cc if re.match(r"^[A-Z]{2}$", cc) else "remote" if r.get("remote") is True and not cc else ""
    if not bucket:
        return {"reason": "location_bucket_unstated"}
    return {"employer": employer, "title": title, "bucket": bucket}


def evaluate20(rows, p) -> dict:
    risk_kinds = ["key_match_below_threshold", "borderline_merge", "transitive_chain", "description_unstated"]
    res = {"status": "ok", "policyVersion": p.get("policyVersion") if is_str(p.get("policyVersion")) else None,
           "excluded": [], "exactDuplicates": [], "groups": [], "risks": [],
           "summary": {"rows": 0, "excluded": 0, "exactDuplicates": 0, "groups": 0, "multiMemberGroups": 0, "largestGroup": 0,
                       "risks": {k: 0 for k in risk_kinds}}}
    t, m = p.get("similarityThreshold"), p.get("borderlineMargin")
    seen, by_key = {}, {}
    for r in rows:
        k = key_of(r, p) if isinstance(r, dict) else {"reason": "missing_identity"}
        if "reason" in k:
            rid = r.get("id") if isinstance(r, dict) else None
            res["excluded"].append({"id": js_string(rid if rid is not None else ""), "reason": k["reason"]})
            continue
        ident = f"{r['source']}\u0000{r['source_job_id']}"
        if ident in seen:
            res["exactDuplicates"].append({"id": r["id"], "of": seen[ident]})
            continue
        seen[ident] = r["id"]
        ks = _frame([k["employer"], k["title"], k["bucket"]])
        by_key.setdefault(ks, {"k": k, "rows": []})["rows"].append(r)
    for entry in by_key.values():
        k, rs = entry["k"], entry["rows"]
        sh = [shingles(r["description"]) if is_str(r.get("description")) else None for r in rs]
        if any(not s for s in sh) and len(rs) > 1:
            res["risks"].append({"kind": "description_unstated", "ids": [r["id"] for r in rs], "similarity": None})
        parent = list(range(len(rs)))

        def find_c(i):  # path compression exactly as the TS recursive find
            if parent[i] == i:
                return i
            parent[i] = find_c(parent[i])
            return parent[i]

        sim = [dict() for _ in rs]
        for i in range(len(rs)):
            for j in range(i + 1, len(rs)):
                if not sh[i] or not sh[j]:
                    continue
                s = jaccard(sh[i], sh[j])
                sim[i][j] = sim[j][i] = s
                if s >= t:
                    parent[find_c(i)] = find_c(j)
                    if s < t + m:
                        res["risks"].append({"kind": "borderline_merge", "ids": [rs[i]["id"], rs[j]["id"]], "similarity": js_round(s * 1000) / 1000})
                else:
                    res["risks"].append({"kind": "key_match_below_threshold", "ids": [rs[i]["id"], rs[j]["id"]], "similarity": js_round(s * 1000) / 1000})
        comps = {}
        for i in range(len(rs)):
            comps.setdefault(find_c(i), []).append(i)
        for idx in comps.values():
            members = [rs[i] for i in idx]
            for a in range(len(idx)):
                for b in range(a + 1, len(idx)):
                    s = sim[idx[a]].get(idx[b])
                    if s is not None and s < t:
                        res["risks"].append({"kind": "transitive_chain", "ids": [rs[idx[a]]["id"], rs[idx[b]]["id"]], "similarity": js_round(s * 1000) / 1000})
            anchor = sorted(f"{x['source']}:{x['source_job_id']}" for x in members)[0]
            res["groups"].append({
                "canonicalVacancyId": "cv1:" + hashlib.sha256(_frame(["cv1", k["employer"], k["title"], k["bucket"], anchor]).encode("utf-8")).hexdigest(),
                "employer": k["employer"], "title": k["title"], "bucket": k["bucket"], "members": [x["id"] for x in members],
                "locations": list(dict.fromkeys(x["location"] for x in members if is_str(x.get("location")))),
                "sources": list(dict.fromkeys(x["source"] for x in members)),
            })
    res["groups"].sort(key=lambda g: (-len(g["members"]), locale_compare_key(g["canonicalVacancyId"])))
    for r in res["risks"]:
        res["summary"]["risks"][r["kind"]] += 1
    res["summary"].update(rows=len(rows), excluded=len(res["excluded"]), exactDuplicates=len(res["exactDuplicates"]),
                          groups=len(res["groups"]), multiMemberGroups=sum(1 for g in res["groups"] if len(g["members"]) > 1),
                          largestGroup=len(res["groups"][0]["members"]) if res["groups"] else 0)
    return res


def py_row20(inputs: dict) -> dict:
    return {"synthetic": evaluate20(inputs["rows"], inputs["policy"])}


# ---------------------------------------------------------------- row 84: supplemental fields
SUPP_FIELDS = ["benefits", "why_join", "recruiter", "easy_apply"]
NOT_STATED84 = "not stated in source"
_WHY_JOIN = re.compile(r"^why (?:join us|join our team|work with us|work for us|work here)\??$", re.I)


def _empty84(v) -> bool:
    return v is None or (isinstance(v, str) and not js_trim(v)) or (isinstance(v, list) and not v) or (isinstance(v, dict) and not v)


def _why_join_sections(description) -> list:
    found, open_ = [], False
    for raw in re.split(r"\r?\n", job_description_text(description, True)):
        line = js_trim(raw)
        if not line:
            continue
        h = _heading_text(line)
        if _WHY_JOIN.search(h):
            found.append({"kind": "headed_section", "extractor": "row84.whyJoinHeading", "heading": h, "items": []})
            open_ = True
            continue
        m = _DS_BULLET.match(line)
        item = js_trim(m.group(1)) if m else None
        if open_ and item:
            found[-1]["items"].append(item)
        else:
            open_ = False
    return [e for e in found if e["items"]]


def _resolve84(evidence, missing):
    if not evidence:
        return {"status": "unknown", "evidence": evidence, "reason": missing}
    values = [e["value"] if e["kind"] == "structured" else e["items"] for e in evidence]
    if any(js_json(v) != js_json(values[0]) for v in values):
        return {"status": "conflicting", "evidence": evidence, "reason": "source values differ; all evidence kept, none chosen"}
    return {"status": "present", "value": values[0], "evidence": evidence}


def _quote84(e) -> str:
    if e["kind"] == "structured":
        return f"{e['name']}: {e['value'] if isinstance(e['value'], str) else js_json(e['value'])}"
    return f"{e['heading'] if e['heading'] is not None else '(benefits heading)'}: {' | '.join(e['items'])}"


def evaluate_job84(job: dict, mapping: dict) -> dict:
    structured_in = [{"field": mapping[s["name"]], "name": s["name"], "value": s.get("value")}
                     for s in (job.get("structured") or []) if js_truthy(mapping.get(s.get("name")))]
    for k in ("source", "id"):
        if not is_str(job.get(k)):
            return {"error": f"invalid input for {job.get('id')}: source, sourceJobId, sourceRowId and parserVersion are required"}

    def structured(field):
        return [{"kind": "structured", "name": s["name"], "value": s["value"]} for s in structured_in
                if s["field"] == field and is_str(s["name"]) and not _empty84(s["value"])]

    benefits = structured("benefits")
    items = description_sections(job.get("description"))["benefits"]
    if items:
        benefits.append({"kind": "headed_section", "extractor": "descriptionSections.benefits", "heading": None, "items": items})
    results = {
        "benefits": _resolve84(benefits, "no structured benefits field and no explicit benefits heading with bullets"),
        "why_join": _resolve84(structured("why_join") + _why_join_sections(job.get("description")), "no structured why-join field and no explicit why-join heading with bullets"),
        "recruiter": _resolve84(structured("recruiter"), "no source-supplied structured recruiter field"),
        "easy_apply": _resolve84(structured("easy_apply"), "no source-supplied structured easy-apply field"),
    }
    fields = {}
    for f in SUPP_FIELDS:
        x = results[f]
        if x["status"] == "present":
            fields[f] = {"value": x["value"], "evidence": " || ".join(_quote84(e) for e in x["evidence"])}
        else:
            conflicting = x["status"] == "conflicting"
            fields[f] = {"value": None, "reason": "conflicting source values" if conflicting else NOT_STATED84,
                         "detail": " || ".join(_quote84(e) for e in x["evidence"]) if conflicting else x.get("reason") or ""}
    return {"id": job["id"], "fields": fields}


def py_row84(inputs: dict) -> dict:
    out = {}
    for name, c in inputs["corpora"].items():
        jobs = [evaluate_job84(j, c["mapping"]) for j in c["jobs"]]
        ok = [j for j in jobs if "error" not in j]
        out[name] = {"jobs": jobs, "coverage": {f: sum(1 for j in ok if j["fields"][f]["value"] is not None) for f in SUPP_FIELDS}}
    return out


# ---------------------------------------------------------------- row 24: title + occupation
def _norm24(s: str) -> str:
    return normalize_title(s)["normalized"] or ""


def evaluate_title(raw, m: dict, countries: dict) -> dict:
    def empty(reason):
        return {"rawTitle": raw if isinstance(raw, str) else None, "coreTitle": None,
                "stripped": {"brackets": [], "location": None, "seniority": []}, "occupation": None, "reason": reason}
    if not isinstance(raw, str) or not js_trim(raw):
        return empty("no title stated")
    brackets = []

    def br(mm):
        brackets.append(js_trim(mm.group(1)))
        return " "
    t = js_trim(re.sub(rf"{S}*[(\[{{]([^)\]}}]*)[)\]}}]", br, raw))
    locations = {_norm24(x) for x in m["locationTerms"] + list(countries.values()) + list(countries.keys())}
    location = None
    seg = re.match(rf"^(.*?[^{JS_WS}]){S}*(?:{S}[-–|/]{S}|,{S}*)(.+)$", t)
    if seg and all(_norm24(p_) in locations for p_ in [x for x in re.split(rf"{S}*(?:,|/|\bor\b|\band\b){S}*", seg.group(2), flags=re.I | re.A) if x]):
        location, t = js_trim(seg.group(2)), seg.group(1)
    tokens = [x for x in _norm24(t).split(" ") if x]
    seniority = []
    lead, trail = {_norm24(x) for x in m["seniorityLeading"]}, {_norm24(x) for x in m["seniorityTrailing"]}
    while len(tokens) > 1 and tokens[0] in lead:
        seniority.append(tokens.pop(0))
    while len(tokens) > 1 and tokens[-1] in trail:
        seniority.append(tokens.pop())
    core = " ".join(tokens) or None
    if not core:
        return {**empty("title empty after normalization"), "stripped": {"brackets": brackets, "location": location, "seniority": seniority}}
    hit = next((o for o in m["occupations"] if core in [_norm24(x) for x in o["titles"]]), None)
    return {"rawTitle": raw, "coreTitle": core, "stripped": {"brackets": brackets, "location": location, "seniority": seniority},
            "occupation": {"code": hit["code"], "system": hit["system"], "label": hit["label"], "validated": False} if hit else None,
            "reason": None if hit else f'core title "{core}" is not in {m["version"]}'}


def py_row24(inputs: dict) -> dict:
    return {name: [evaluate_title(t, inputs["map"], inputs["countries"]) for t in titles] for name, titles in inputs["corpora"].items()}


# ---------------------------------------------------------------- row 34: alias table + agency classifier
AGENCY_RULES = [
    ("staffing", r"\bstaffing\b"), ("recruitment", r"\brecruitment\b"),
    ("recruiting_firm", r"\brecruiting (?:firm|agency|group|partners|solutions)\b"), ("recruiters", r"\brecruiters\b"),
    ("headhunting", r"\bhead ?hunt(?:ers?|ing)\b"), ("executive_search", r"\bexecutive search\b"),
    ("employment_agency", r"\b(?:employment|placement|temp|temping) agency\b"),
    ("manpower_services", r"\bmanpower (?:services|solutions|consultants?)\b"),
]
NOT_AGENCY = {"smartrecruiters": "ats_vendor", "recruitee": "ats_vendor", "greenhouse": "ats_vendor", "lever": "ats_vendor",
              "workable": "ats_vendor", "jazzhr": "ats_vendor", "breezy hr": "ats_vendor", "zoho recruit": "ats_vendor"}


def fold34(s: str) -> str:
    return js_trim(re.sub(f"{S}+", " ", unicodedata.normalize("NFKC", s).lower()))


def classify_agency(name) -> dict:
    if not is_str(name):
        return {"flagged": False, "rule": None, "reason": "no_name_stated"}
    n = fold34(name)
    if n in NOT_AGENCY:
        return {"flagged": False, "rule": None, "reason": f"control:{NOT_AGENCY[n]}"}
    if not re.search(S, n):
        return {"flagged": False, "rule": None, "reason": "single_token_not_read"}
    for rid, pat in AGENCY_RULES:
        mm = re.search(pat.replace(" ", " "), n, re.I | re.A)
        if mm:
            return {"flagged": True, "rule": rid, "reason": f'name contains "{mm.group(0)}"'}
    return {"flagged": False, "rule": None, "reason": "no_explicit_agency_term"}


def resolve_alias(table: list, name) -> dict:
    if not is_str(name):
        return {"employer": None, "reason": "no_name_stated"}
    n = fold34(name)
    row = next((r for r in table if fold34(r["canonical"]) == n or any(fold34(a["alias"]) == n for a in r["aliases"])), None)
    if not row:
        return {"employer": None, "reason": "no_alias_evidence"}
    return {"employer": row["canonical"], "reason": "canonical" if fold34(row["canonical"]) == n else "alias"}


def build_alias_table(reviewed: list, claims: list, token_only: list) -> dict:
    rows = {}

    def add(canonical, alias, prov):
        key = fold34(canonical)
        row = rows.setdefault(key, {"canonical": canonical, "canonicalProvenance": [], "aliases": []})
        if fold34(alias) == key:
            if prov not in row["canonicalProvenance"]:
                row["canonicalProvenance"].append(prov)
            return
        a = next((x for x in row["aliases"] if fold34(x["alias"]) == fold34(alias)), None)
        if a:
            if prov not in a["provenance"]:
                a["provenance"].append(prov)
        else:
            row["aliases"].append({"alias": alias, "provenance": [prov]})

    for r in reviewed:
        add(r["canonical"], r["canonical"], r["source"])
        add(r["canonical"], r["token"], r["source"])
    by_board = {}
    for c in claims:
        if js_truthy(c.get("ats")) and js_truthy(c.get("token")):
            by_board.setdefault(f"{c['ats']}:{c['token'].lower()}", []).append(c)
    for board, cs in by_board.items():
        names = list(dict.fromkeys(fold34(c["name"]) for c in cs))
        if len(names) < 2:
            continue
        hit = next((r for r in reviewed if fold34(r["canonical"]) in names), None)
        canonical = hit["canonical"] if hit else cs[0]["name"]
        for c in cs:
            add(canonical, c["name"], f"{c['source']} (board {board})")
    named = {c["token"].lower() for c in claims if js_truthy(c.get("token"))}
    tok = {}
    for t in token_only:
        k = t["token"].lower()
        if k in named:
            continue
        tok.setdefault(k, {})[f"{t['ats']}:{t['token']}"] = True
    unresolved = {}
    for token, b in sorted(tok.items(), key=lambda kv: locale_compare_key(kv[0])):
        if len(b) > 1:
            unresolved[token] = sorted(x.split(":")[0] for x in b)
    alias_rows = sorted((r for r in rows.values() if r["aliases"]), key=lambda r: locale_compare_key(r["canonical"]))
    return {"aliasRows": alias_rows, "unresolved": unresolved}


def py_row34(inputs: dict) -> dict:
    table = build_alias_table(inputs["reviewed"], inputs["claims"], inputs["tokenOnly"])
    return {"aliasTable": table,
            "classify": [classify_agency(n) for n in inputs["names"]],
            "resolve": [resolve_alias(table["aliasRows"], n) for n in inputs["names"]]}


PY = {"20": py_row20, "30": py_row30, "37": py_row37, "84": py_row84, "24": py_row24, "34": py_row34, "38": py_row38}

# ---------------------------------------------------------------- TS drivers (capture + live)
# Each driver imports the evaluator from <root> and prints {"inputs":..., "expected":...}. TZ is pinned to UTC.
_IMPORT = 'const root = process.env.PARITY_ROOT!; const imp = (p: string) => import(pathToFileURL(path.join(root, p)).href);'
_HEAD = 'import fs from "node:fs"; import path from "node:path"; import { pathToFileURL } from "node:url";\n' + _IMPORT + "\n"
DRIVERS = {
    "20": ("scripts/analysis/canonical-vacancy-evaluator.ts", """
const m = await imp("scripts/analysis/canonical-vacancy-evaluator.ts");
const rows = JSON.parse(fs.readFileSync(path.join(root, "scripts/analysis/fixtures/canonical-vacancy-corpus.json"), "utf8")).rows;
out({ rows, policy: m.DEFAULT_POLICY }, { synthetic: m.evaluate(rows, m.DEFAULT_POLICY) });"""),
    "30": ("scripts/analysis/employer-fact-provenance.ts", """
const m = await imp("scripts/analysis/employer-fact-provenance.ts");
const corpora = { extractor: m.extractorCorpus(root), synthetic: JSON.parse(fs.readFileSync(path.join(root, "scripts/analysis/fixtures/employer-fact-provenance-corpus.json"), "utf8")).employers };
out({ sourceFields: m.SOURCE_FIELDS, corpora }, Object.fromEntries(Object.entries(corpora).map(([k, c]) => [k, m.evaluate(c)])));"""),
    "37": ("scripts/analysis/source-destination-leaks.ts", """
const m = await imp("scripts/analysis/source-destination-leaks.ts");
const corpora = { adapter: m.adapterFixtureRows(root), synthetic: JSON.parse(fs.readFileSync(path.join(root, "scripts/analysis/fixtures/source-destination-corpus.json"), "utf8")).rows };
out({ denylist: m.DEFAULT_DENYLIST, corpora }, Object.fromEntries(Object.entries(corpora).map(([k, c]) => [k, m.scan(c, m.DEFAULT_DENYLIST)])));"""),
    "84": ("scripts/analysis/supplemental-fields-evaluator.ts", """
const m = await imp("scripts/analysis/supplemental-fields-evaluator.ts");
const synth = JSON.parse(fs.readFileSync(path.join(root, "scripts/analysis/fixtures/supplemental-fields-corpus.json"), "utf8"));
const corpora = { adapter: { jobs: m.adapterFixtureJobs(root), mapping: m.FIXTURE_MAPPING }, synthetic: { jobs: synth.jobs, mapping: synth.mapping } };
const run = (c: any) => { const jobs = c.jobs.map((j: any) => { try { return m.evaluateJob(j, c.mapping); } catch (e: any) { return { error: e.message }; } });
  return { jobs, coverage: m.coverage(jobs.filter((j: any) => !j.error)) }; };
out({ corpora }, Object.fromEntries(Object.entries(corpora).map(([k, c]) => [k, run(c)])));"""),
    "24": ("scripts/analysis/title-occupation-evaluator.ts", """
const m = await imp("scripts/analysis/title-occupation-evaluator.ts");
const c = await imp("src/lib/countries.ts");
const map = m.loadMap(path.join(root, "scripts/analysis/title-occupation-map.v1.json"));
const corpora = { adapter: m.fixtureTitles(root), synthetic: JSON.parse(fs.readFileSync(path.join(root, "scripts/analysis/fixtures/title-occupation-corpus.json"), "utf8")).cases.map((x: any) => x.title) };
out({ map, countries: c.COUNTRY_CODE_TO_NAME, corpora }, Object.fromEntries(Object.entries(corpora).map(([k, ts]) => [k, (ts as string[]).map((t) => m.evaluateTitle(t, map))])));"""),
    "34": ("scripts/analysis/employer-alias-agency.ts", """
const m = await imp("scripts/analysis/employer-alias-agency.ts");
// Claim collection copied from main() (data loading, not check logic) so the inputs can be pinned.
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8").replace(/\\r\\n/g, "\\n");
const json = (rel: string) => JSON.parse(read(rel));
const s = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const claims: any[] = [], tokenOnly: any[] = [];
const take = (rows: any[], file: string, nameKeys: string[]) => rows.forEach((r, i) => {
  const ats = s(r.ats) ? r.ats : null, token = s(r.token) ? r.token : s(r.tenant) ? r.tenant : s(r.slug) ? r.slug : null;
  const names = Array.from(new Set(nameKeys.map((k) => r[k]).filter(s)));
  for (const name of names) claims.push({ name: (name as string).trim(), ats, token, source: `${file}[${i}]` });
  if (!names.length && ats && token) tokenOnly.push({ ats, token });
});
const seeds = json("scripts/scraper/company_seeds.json");
take(json("data/ats-company-registry.json"), "data/ats-company-registry.json", ["company", "name"]);
take(seeds.layer1_public_ats, "scripts/scraper/company_seeds.json#layer1_public_ats", ["name"]);
take(seeds.layer2_enterprise_json.workday_cxs.map((r: any) => ({ ...r, ats: "workday" })), "scripts/scraper/company_seeds.json#workday_cxs", ["name"]);
take(json("data/ats-candidates.json"), "data/ats-candidates.json", ["company"]);
take(json("data/ats-candidates-all.json"), "data/ats-candidates-all.json", ["company"]);
const reviewed = m.parseCompanyAliases(read("scripts/scraper/enrichment.py"), "scripts/scraper/enrichment.py");
const controls = ["", "   ", "Acme Staffing", "ACME  RECRUITMENT Ltd", "Smart Recruiters", "SmartRecruiters", "Breezy HR", "Lever",
  "criminaljusticeagency", "The Brand Agency", "Head Hunters Inc", "Executive Search Partners", "Temp Agency", "Manpower Services",
  "Recruiting Solutions", "Microsoft India", "Microsoft", "MAP", "map", "Global Talent Solutions", "IT Services"];
const names = Array.from(new Set(claims.map((c) => c.name))).concat(controls);
// buildAliasTable reads tokenOnly as a set of "ats:token" and reports a token only when it sits on 2+ entries, so
// deduping and dropping tokens seen once leave its output identical and keep the pin small (27k -> ~2k entries).
const uniq = Array.from(new Map(tokenOnly.map((t) => [`${t.ats}:${t.token}`, t])).values());
const per = new Map<string, number>();
uniq.forEach((t) => per.set(t.token.toLowerCase(), (per.get(t.token.toLowerCase()) ?? 0) + 1));
const tokens = uniq.filter((t) => per.get(t.token.toLowerCase())! > 1);
const full = m.buildAliasTable(reviewed, claims, tokenOnly);
const aliasTable = m.buildAliasTable(reviewed, claims, tokens);
if (JSON.stringify(full) !== JSON.stringify(aliasTable)) throw new Error("token pre-filter changed buildAliasTable output");
out({ reviewed, claims, tokenOnly: tokens, names }, { aliasTable, classify: names.map((n: string) => m.classifyAgency(n)), resolve: names.map((n: string) => m.resolveAlias(aliasTable.aliasRows, n)) });"""),
    "38": ("scripts/analysis/timestamp-freshness-evaluator.ts", """
const m = await imp("scripts/analysis/timestamp-freshness-evaluator.ts");
const rows = JSON.parse(fs.readFileSync(path.join(root, "scripts/analysis/fixtures/timestamp-corpus.json"), "utf8")).rows;
const params = { now: "2026-12-03T00:00:00Z", staleAfterHours: 72, stampToleranceSeconds: 5 };
out({ rows, params }, { synthetic: m.evaluateTimestamps(rows, params) });"""),
}
_OUT = 'function out(inputs: unknown, expected: unknown) { process.stdout.write(JSON.stringify({ inputs, expected })); }\n'


def tsx_bin(root: pathlib.Path) -> pathlib.Path | None:
    if os.environ.get("PARITY_TSX"):
        return pathlib.Path(os.environ["PARITY_TSX"])
    for base in (root, ROOT):
        for name in ("tsx.cmd", "tsx"):
            p = base / "node_modules" / ".bin" / name
            if p.exists():
                return p
    return None


def run_ts(row: str, root: pathlib.Path) -> dict:
    """Run the row's TS evaluator in <root> and return {"inputs", "expected"}."""
    tsx = tsx_bin(root)
    if tsx is None:
        raise RuntimeError("node_modules/.bin/tsx not found")
    rel, body = DRIVERS[row]
    with tempfile.TemporaryDirectory() as tmp:
        drv = pathlib.Path(tmp) / f"parity-driver-{row}.mts"
        drv.write_text(_HEAD + _OUT + body + "\n", encoding="utf-8")
        env = {**os.environ, "TZ": "UTC", "PARITY_ROOT": str(root)}
        proc = subprocess.run([str(tsx), "--tsconfig", str(root / "tsconfig.json"), str(drv)], cwd=str(root), env=env,
                              capture_output=True, text=True, encoding="utf-8", timeout=600)
    if proc.returncode != 0:
        raise RuntimeError(f"TS driver for row {row} failed:\n{proc.stderr[-4000:]}")
    return json.loads(proc.stdout)


# ---------------------------------------------------------------- comparison
def _canon(v):
    return json.loads(js_json(v))


def diff_report(expected, actual, label: str) -> str:
    e = json.dumps(_canon(expected), indent=1, ensure_ascii=False, sort_keys=False).splitlines()
    a = json.dumps(_canon(actual), indent=1, ensure_ascii=False, sort_keys=False).splitlines()
    return "\n".join(difflib.unified_diff(e, a, f"{label} (TS)", f"{label} (Python)", lineterm="", n=2))


def fixture_path(row: str) -> pathlib.Path:
    return FIXTURES / f"parity_row{row}.json"


def load_fixture(row: str) -> dict:
    return json.loads(fixture_path(row).read_text(encoding="utf-8"))


def check_pinned(row: str) -> str:
    """'' when Python reproduces the pinned TS output, else a unified diff."""
    fx = load_fixture(row)
    actual = PY[row](fx["inputs"])
    return "" if _canon(actual) == _canon(fx["expected"]) else diff_report(fx["expected"], actual, f"row {row}")


def live_available(row: str, root: pathlib.Path = ROOT) -> bool:
    return (root / DRIVERS[row][0]).exists() and tsx_bin(root) is not None


def check_live(row: str, root: pathlib.Path = ROOT) -> str:
    """'' when Python, run on the inputs the live TS evaluator in <root> reads today, reproduces its output.
    Inputs may legitimately move (row 34 reads repo data the scraper lane edits); the logic must still agree."""
    live = run_ts(row, root)
    actual = PY[row](live["inputs"])
    return "" if _canon(actual) == _canon(live["expected"]) else diff_report(live["expected"], actual, f"row {row} (live)")


def capture(row: str, ts_root: pathlib.Path, pr: str) -> pathlib.Path:
    import subprocess as sp
    data = run_ts(row, ts_root)
    head = sp.run(["git", "-C", str(ts_root), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    branch = sp.run(["git", "-C", str(ts_root), "rev-parse", "--abbrev-ref", "HEAD"], capture_output=True, text=True).stdout.strip()
    fx = {"row": row, "evaluator": DRIVERS[row][0], "capturedFrom": {"pr": int(pr), "branch": branch, "head": head},
          "note": "Pinned TS evaluator inputs + output. Regenerate: python scripts/analysis/parity_check.py --capture "
                  f"{row} --ts-root <checkout> --pr {pr}", **data}
    path = fixture_path(row)
    text = json.dumps(fx, ensure_ascii=False, indent=1)
    if len(text) > 200_000:  # row 34 pins ~1k claims: one line per top-level key
        text = "{\n" + ",\n".join(f" {json.dumps(k)}: {json.dumps(v, ensure_ascii=False, separators=(',', ':'))}" for k, v in fx.items()) + "\n}"
    path.write_text(text + "\n", encoding="utf-8", newline="\n")
    return path


def main(argv: list[str]) -> int:
    if "--capture" in argv:
        row = argv[argv.index("--capture") + 1]
        path = capture(row, pathlib.Path(argv[argv.index("--ts-root") + 1]).resolve(), argv[argv.index("--pr") + 1])
        print(f"pinned {path.relative_to(ROOT)}")
        return 0
    failed = 0
    for row in ROWS:
        d = check_pinned(row)
        live = "skipped (TS evaluator not in this checkout)" if not live_available(row) else ("ok" if not (ld := check_live(row)) else "MISMATCH")
        print(f"row {row}: pinned {'ok' if not d else 'MISMATCH'}; live {live}")
        if d:
            print(d)
        failed += bool(d) or live == "MISMATCH"
    return 1 if failed else 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(main(sys.argv[1:]))
