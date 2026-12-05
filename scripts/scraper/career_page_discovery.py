"""Offline career-page discovery for website-only companies, from supplied HTML snapshots (stacked on #890).

Reads explicit company rows and caller-supplied homepage snapshots. It never fetches anything: a company without a
snapshot stays `unknown`. Only explicit link evidence is used: an anchor whose text or URL path names a careers/jobs
term from a versioned synonym list, or an explicit ATS URL classified by #890's `classify_link` (which uses
`ats_detect`). Company names, domains, images, plain text and search snippets are never read as evidence.

A discovered link is a candidate, never verified, live or enabled. Outputs feed #933 (company rows) and #939
(pattern summary) as files; this module writes no registry, workflow or database and imports neither.

  python -m scripts.scraper.career_page_discovery --companies companies.json --snapshots snapshots.json \
      --out-dir out/ [--synonyms synonyms.json] [--batch-size 50] [--checkpoint out/checkpoint.json] [--max-batches N]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import unicodedata
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urljoin, urlsplit

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))
from scripts.scraper import ats_detect as ad
from scripts.scraper import ats_discovery as disc

CONTRACT_VERSION = "career-page-discovery-v1"
INPUT_CONTRACT_VERSION = "career-page-discovery-input-v1"
PIPELINE_CONTRACT = "verified-board-pipeline-v1"  # #933 company-row shape this output maps to
DEFAULT_SYNONYMS = {"version": "career-synonyms-v1",
                    "terms": ["careers", "career", "jobs", "job openings", "openings", "vacancies", "work with us"]}
CLASSES = ("ats_candidate", "custom_career_page", "unsupported", "unknown", "conflicting", "invalid")
DEFAULT_BATCH_SIZE = 50
MAX_EVIDENCE = 20
_LANDMARKS = {"nav", "header", "footer", "main", "aside"}
_HASH_RE = re.compile(r"^sha256:[0-9a-f]{64}$")
REPO = Path(__file__).resolve().parent.parent.parent
FORBIDDEN_OUT = (REPO / "data", REPO / ".github")

# Mirror of #933 verified_board_pipeline._pattern / _CAREER_LABELS / _CAREER_PATHS so the summary groups match #939.
# shortcut: copied because #933 is not merged; import it instead once #933 is on main.
_933_CAREER_LABELS = {"careers", "career", "jobs", "join", "work", "apply", "talent"}
_933_CAREER_PATHS = {"careers", "career", "jobs", "join-us", "joinus", "work-with-us", "opportunities", "vacancies",
                     "karriere", "carreiras", "empleo", "openings"}


class CareerDiscoveryError(ValueError):
    pass


# ---- synonyms -------------------------------------------------------------------------------------

def _fold(text: str) -> str:
    """Casefolded, NFKC, every non-letter/digit run collapsed to one space."""
    text = unicodedata.normalize("NFKC", text or "").casefold()
    return " ".join(re.findall(r"\w+", text))


def load_synonyms(obj: Any) -> dict:
    if not (isinstance(obj, dict) and isinstance(obj.get("version"), str) and obj["version"].strip()
            and isinstance(obj.get("terms"), list) and obj["terms"]
            and all(isinstance(t, str) and _fold(t) for t in obj["terms"])):
        raise CareerDiscoveryError("synonyms must be {version: str, terms: [non-empty str, ...]}")
    return {"version": obj["version"], "terms": sorted({_fold(t) for t in obj["terms"]})}


def match_career(anchor_text: str, url: str, synonyms: dict, company_name: str = "") -> dict | None:
    """Explicit match only: a term as whole words in the anchor text (with the company's own name removed first),
    or a URL path segment equal to a term (spaces as - or _). Returns {by, term} or None."""
    text = f" {_fold(anchor_text)} "
    if _fold(company_name):
        text = text.replace(f" {_fold(company_name)} ", " ")
    for term in synonyms["terms"]:
        if f" {term} " in text:
            return {"by": "anchor_text", "term": term}
    segs = [_fold(unquote(s)) for s in urlsplit(url).path.split("/") if s]
    for term in synonyms["terms"]:
        if term in segs:
            return {"by": "url_path", "term": term}
    return None


# ---- HTML (extends #890's parser with anchor text and landmark context) ----------------------------

class _AnchorParser(disc._LinkParser):
    """#890 URL-attribute rules plus, for <a>/<area>, the visible text and the enclosing landmark.
    Text comes only from text nodes inside the anchor; image alt/title attributes are not read."""

    def __init__(self) -> None:
        super().__init__()
        self.meta: list[dict] = []          # parallel to self.links
        self._landmarks: list[str] = []
        self._open: dict | None = None

    def handle_starttag(self, tag, attrs):
        before = len(self.links)
        super().handle_starttag(tag, attrs)
        context = self._landmarks[-1] if self._landmarks else "body"
        for _ in range(len(self.links) - before):
            self.meta.append({"text": [], "context": context})
        if tag == "a" and len(self.links) > before:
            self._open = self.meta[-1]
        if tag in _LANDMARKS:
            self._landmarks.append(tag)

    def handle_startendtag(self, tag, attrs):
        before = len(self.links)
        super().handle_starttag(tag, attrs)
        context = self._landmarks[-1] if self._landmarks else "body"
        for _ in range(len(self.links) - before):
            self.meta.append({"text": [], "context": context})

    def handle_endtag(self, tag):
        if tag == "a":
            self._open = None
        if tag in _LANDMARKS and tag in self._landmarks:
            del self._landmarks[len(self._landmarks) - 1 - self._landmarks[::-1].index(tag):]

    def handle_data(self, data):
        if self._open is not None:
            self._open["text"].append(data)


def extract_anchors(html: str, page_url: str, max_links: int = disc.MAX_LINKS) -> list[dict]:
    """Every web link as {source, original_href, resolved_url, anchor_text, context}, in document order."""
    p = _AnchorParser()
    p.feed(html)
    p.close()
    base = urljoin(page_url, p.base) if p.base else page_url
    out = []
    for (source, raw), meta in zip(p.links, p.meta):
        if disc._SCHEME.match(raw) and not raw.lower().startswith(("http:", "https:")):
            continue  # mailto:, tel:, javascript:, data:
        url = urljoin(base, raw)
        if not url.lower().startswith(("http://", "https://")):
            continue
        out.append({"source": source, "original_href": raw, "resolved_url": url,
                    "anchor_text": " ".join(" ".join(meta["text"]).split()), "context": meta["context"]})
        if len(out) > max_links:
            raise CareerDiscoveryError(f"more than {max_links} links; result would be incomplete")
    return out


# ---- per company ----------------------------------------------------------------------------------

def _sha(obj: Any) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def content_hash(html: str) -> str:
    return "sha256:" + hashlib.sha256(html.encode("utf-8")).hexdigest()


def _host_skipped(host: str) -> bool:
    return any(host == h or host.endswith("." + h) for h in disc._SKIP_HOSTS)


def _row_problem(row: dict) -> str | None:
    if row.get("contract_version") != INPUT_CONTRACT_VERSION:
        return f"contract_version must be {INPUT_CONTRACT_VERSION}"
    if not isinstance(row.get("source_version"), str) or not row["source_version"].strip():
        return "source_version missing"
    if not isinstance(row.get("company_name"), str) or not row["company_name"].strip():
        return "company_name missing"
    if not ad.normalize_url(row.get("website_url") if isinstance(row.get("website_url"), str) else "")[0]:
        return "website_url missing or invalid"
    return None


def _snapshot_problem(snap: dict, website: str) -> str | None:
    for f in ("original_url", "final_url", "fetched_at", "content_hash", "html"):
        if not isinstance(snap.get(f), str) or (f != "html" and not snap[f].strip()):
            return f"snapshot {f} missing"
    if type(snap.get("http_status")) is not int:
        return "snapshot http_status missing or not an integer"
    if not _HASH_RE.match(snap["content_hash"]):
        return "snapshot content_hash must be sha256:<64 hex>"
    if content_hash(snap["html"]) != snap["content_hash"]:
        return "snapshot content_hash does not match html"
    if ad.normalize_url(snap["original_url"])[0] != ad.normalize_url(website)[0]:
        return "snapshot original_url does not match the company website_url"
    if not ad.normalize_url(snap["final_url"])[0]:
        return "snapshot final_url invalid"
    return None


def discover_company(row: dict, snapshot: dict | None, synonyms: dict) -> dict:
    """One deterministic discovery record. verification_status is always unverified."""
    rec = {"contract_version": CONTRACT_VERSION, "source_row": row.get("source_row"),
           "source_version": row.get("source_version"), "company_name": row.get("company_name"),
           "original_website_url": row.get("website_url"), "synonyms_version": synonyms["version"],
           "snapshot": None, "classification": None, "reason": None, "ats_candidates": [], "career_pages": [],
           "rejected": [], "verification_status": "unverified"}

    def done(cls, reason):
        return {**rec, "classification": cls, "reason": reason}

    problem = _row_problem(row)
    if problem:
        return done("invalid", problem)
    if snapshot is None:
        return done("unknown", "no_snapshot_supplied; nothing is fetched")
    problem = _snapshot_problem(snapshot, row["website_url"])
    if problem:
        return done("invalid", problem)
    rec["snapshot"] = {k: snapshot[k] for k in ("original_url", "final_url", "http_status", "fetched_at", "content_hash")}
    status = snapshot["http_status"]
    if not 200 <= status < 300:
        return done("unknown", f"snapshot_http_{status}: supplied status only, not a dead-site or dead-board claim")
    size = len(snapshot["html"].encode("utf-8"))
    if size > disc.MAX_PAGE_BYTES:
        return done("unknown", f"snapshot is {size} bytes, over the {disc.MAX_PAGE_BYTES}-byte cap; not parsed")
    try:
        links = extract_anchors(snapshot["html"], snapshot["final_url"])
    except CareerDiscoveryError as exc:
        return done("unknown", str(exc))

    ats: dict[str, dict] = {}
    pages: dict[str, dict] = {}
    rejected: dict[tuple, dict] = {}
    for link in links:
        ev = {**link, "snapshot_hash": snapshot["content_hash"]}
        c = disc.classify_link(link["resolved_url"])
        if c["kind"] in ("board", "unsupported_board"):
            b = ats.setdefault(c["key"], {"destination": c["key"], "ats": c["ats"], "identifiers": c["identifiers"],
                                          "support": "supported" if c["kind"] == "board" else "unsupported",
                                          "evidence": []})
            b["evidence"].append(ev)
            continue
        if c["kind"] in ("lookalike", "vendor_site", "incomplete"):
            rejected.setdefault((c["kind"], link["resolved_url"]), {"kind": c["kind"], "reason": c["reason"], **ev})
            continue
        if not link["source"].startswith(("a[", "area[")):
            continue  # career pages come from anchors only; embeds/scripts count only as explicit ATS URLs
        m = match_career(link["anchor_text"], link["resolved_url"], synonyms, row["company_name"])
        if not m:
            continue
        norm, host, _err = ad.normalize_url(link["resolved_url"])
        if not norm:
            continue
        path = urlsplit(norm).path.lower()
        if _host_skipped(host or "") or path.endswith(disc._FILE_EXTS):
            rejected.setdefault(("not_a_career_page", norm), {"kind": "not_a_career_page",
                                "reason": "third-party job site or file link", **ev, "match": m})
            continue
        if not path.strip("/"):
            continue  # a link to a site root is never a careers page, whatever its text says
        pg = pages.setdefault(norm, {"destination": norm, "pattern": pattern_933(norm), "evidence": []})
        pg["evidence"].append({**ev, "match": m})

    def finish(items):
        out = []
        for _, item in sorted(items.items()):
            evs = sorted(item["evidence"], key=lambda e: (e["resolved_url"], e["source"], e["original_href"], e["anchor_text"]))
            out.append({**item, "evidence_count": len(evs), "evidence": evs[:MAX_EVIDENCE]})
        return out

    rec.update(ats_candidates=finish(ats), career_pages=finish(pages),
               rejected=sorted(rejected.values(), key=lambda r: (r["kind"], r["resolved_url"], r["source"])))
    if len(ats) > 1:
        return done("conflicting", f"{len(ats)} distinct ATS boards linked; all evidence kept, none chosen")
    if ats:
        only = rec["ats_candidates"][0]
        if only["support"] == "supported":
            return done("ats_candidate", f"one explicit {only['ats']} link; unverified, company match unconfirmed")
        return done("unsupported", f"one explicit {only['ats']} link; no connector exists")
    if len(pages) > 1:
        return done("conflicting", f"{len(pages)} distinct career-page links; all evidence kept, none chosen")
    if pages:
        return done("custom_career_page", "one explicit careers link on a non-ATS page; unverified")
    return done("unknown", "no explicit career or ATS link in the supplied snapshot")


# ---- #933 / #939 shapes -----------------------------------------------------------------------------

def pattern_933(url: str) -> str:
    """#933 `_pattern` for a website-only/custom URL (see the mirror note at the top)."""
    det = ad.detect_ats(url)
    if det["status"] == ad.UNSUPPORTED:
        return f"ats:{det['ats']}"
    if det["status"] == ad.LOOKALIKE:
        return "lookalike_ats_host"
    parts = urlsplit(det["normalized_url"] or "")
    labels = (parts.hostname or "").split(".")
    prefix = f"{labels[0]}.<domain>" if len(labels) > 2 and labels[0] in _933_CAREER_LABELS else "<domain>"
    segs = [s for s in parts.path.split("/") if s]
    path = "/" if not segs else (f"/{segs[0].lower()}" if segs[0].lower() in _933_CAREER_PATHS else "/<other>")
    return prefix + path


def to_pipeline_row(rec: dict) -> dict | None:
    """#933 company row (source_row, source_version, company_name, website_url, known_ats_url) for
    verified_board_pipeline.detect/run_pipeline, or None when the record has no single destination. #933 re-detects
    the URLs. JSON, not CSV: #933's CSV reader renumbers source_row.
    - ATS rows: website_url is the original website, known_ats_url the first explicit ATS link.
    - Custom pages: website_url is the discovered careers URL, because #933 derives a non-ATS row's pattern from
      website_url; the homepage stays in original_website_url."""
    base = {"source_row": rec["source_row"], "source_version": rec["source_version"], "company_name": rec["company_name"]}
    if rec["classification"] in ("ats_candidate", "unsupported"):
        urls = {"website_url": rec["original_website_url"], "known_ats_url": rec["ats_candidates"][0]["evidence"][0]["resolved_url"]}
    elif rec["classification"] == "custom_career_page":
        urls = {"website_url": rec["career_pages"][0]["evidence"][0]["resolved_url"], "known_ats_url": ""}
    else:
        return None
    return {**base, **urls, "original_website_url": rec["original_website_url"],
            "discovery_classification": rec["classification"], "discovery_contract_version": CONTRACT_VERSION,
            "verification_status": "unverified"}


def pattern_summary(records: list[dict]) -> dict:
    """#933 custom_pattern_report.json shape, which #939 reads as --custom-report. Patterns only; no adapter flag."""
    groups: dict[str, list[int]] = {}
    for r in records:
        if r["classification"] == "unsupported":
            p = f"ats:{r['ats_candidates'][0]['ats']}"
        elif r["classification"] == "custom_career_page":
            p = r["career_pages"][0]["pattern"]
        else:
            continue
        groups.setdefault(p, []).append(r["source_row"])
    return {"contract_version": CONTRACT_VERSION, "pattern_contract": PIPELINE_CONTRACT,
            "groups": [{"pattern": p, "count": len(rows), "source_rows": sorted(rows)[:20]}
                       for p, rows in sorted(groups.items(), key=lambda kv: (-len(kv[1]), kv[0]))]}


# ---- batch run with checkpoint ------------------------------------------------------------------------

def _index_inputs(companies: list, snapshots: list) -> tuple[list[dict], dict[int, dict], list]:
    if not isinstance(companies, list) or not isinstance(snapshots, list):
        raise CareerDiscoveryError("companies and snapshots must be JSON lists")
    rows, seen = [], set()
    for i, r in enumerate(companies):
        n = r.get("source_row") if isinstance(r, dict) else None
        if type(n) is not int or n < 1:
            raise CareerDiscoveryError(f"companies[{i}] needs a positive integer source_row")
        if n in seen:
            raise CareerDiscoveryError(f"source_row {n} supplied twice")
        seen.add(n)
        rows.append(r)
    snaps: dict[int, dict] = {}
    unmatched = []
    for i, s in enumerate(snapshots):
        n = s.get("source_row") if isinstance(s, dict) else None
        if type(n) is not int:
            raise CareerDiscoveryError(f"snapshots[{i}] needs an integer source_row")
        if n in snaps:
            raise CareerDiscoveryError(f"two snapshots for source_row {n}")
        if n not in seen:
            unmatched.append(n)
        snaps[n] = s
    return sorted(rows, key=lambda r: r["source_row"]), snaps, sorted(unmatched)


def fingerprint(rows: list[dict], snaps: dict[int, dict], synonyms: dict) -> str:
    return _sha({"rows": rows, "snapshots": {str(k): {f: v.get(f) for f in ("original_url", "final_url", "http_status",
                 "fetched_at", "content_hash")} for k, v in sorted(snaps.items())}, "synonyms": synonyms})


def run(companies: list, snapshots: list, synonyms: dict | None = None, batch_size: int = DEFAULT_BATCH_SIZE,
        checkpoint: dict | None = None, max_batches: int | None = None) -> dict:
    synonyms = load_synonyms(synonyms or DEFAULT_SYNONYMS)
    if batch_size < 1:
        raise CareerDiscoveryError("batch_size must be positive")
    rows, snaps, unmatched = _index_inputs(companies, snapshots)
    fp = fingerprint(rows, snaps, synonyms)
    records, batches, start = [], [], 0
    if checkpoint is not None:
        if checkpoint.get("contract_version") != CONTRACT_VERSION or checkpoint.get("input_fingerprint") != fp \
                or checkpoint.get("batch_size") != batch_size:
            raise CareerDiscoveryError("checkpoint does not match these inputs, contract or batch size")
        records, batches, start = list(checkpoint["records"]), list(checkpoint["completed_batches"]), checkpoint["next_index"]
    done_batches = 0
    while start < len(rows) and (max_batches is None or done_batches < max_batches):
        chunk = rows[start:start + batch_size]
        bid = f"cpd-{start // batch_size + 1:04d}-{_sha([fp, [r['source_row'] for r in chunk]])[:10]}"
        records.extend(discover_company(r, snaps.get(r["source_row"]), synonyms) for r in chunk)
        batches.append(bid)
        start += len(chunk)
        done_batches += 1
    counts = {c: sum(r["classification"] == c for r in records) for c in CLASSES}
    return {
        "report": {"contract_version": CONTRACT_VERSION, "input_contract_version": INPUT_CONTRACT_VERSION,
                   "synonyms": synonyms, "complete": start >= len(rows), "companies": len(rows),
                   "processed": len(records), "counts": counts, "unmatched_snapshot_rows": unmatched,
                   "requests_made": 0, "verified": 0,
                   "note": "Supplied snapshots only. A candidate is not verified, live or enabled.", "records": records},
        "pipeline_rows": [p for p in (to_pipeline_row(r) for r in records) if p],
        "pattern_summary": pattern_summary(records),
        "checkpoint": {"contract_version": CONTRACT_VERSION, "input_fingerprint": fp, "batch_size": batch_size,
                       "next_index": start, "total": len(rows), "completed_batches": batches, "records": records},
    }


def write_outputs(result: dict, out_dir: Path) -> list[Path]:
    target = Path(out_dir).resolve()
    for bad in FORBIDDEN_OUT:
        if target == bad.resolve() or bad.resolve() in target.parents:
            raise CareerDiscoveryError(f"refusing to write into {bad}")
    target.mkdir(parents=True, exist_ok=True)
    paths = []
    for name, key in (("discovery_report.json", "report"), ("pattern_summary.json", "pattern_summary"),
                      ("checkpoint.json", "checkpoint"), ("pipeline_rows.json", "pipeline_rows")):
        p = target / name
        p.write_text(json.dumps(result[key], indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        paths.append(p)
    return paths


def _load(path: Path | None) -> Any:
    return json.loads(path.read_text(encoding="utf-8")) if path else None


def main(argv: list[str] | None = None) -> int:
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    a.add_argument("--companies", required=True, type=Path)
    a.add_argument("--snapshots", required=True, type=Path)
    a.add_argument("--synonyms", type=Path)
    a.add_argument("--batch-size", type=int, default=DEFAULT_BATCH_SIZE)
    a.add_argument("--checkpoint", type=Path, help="resume from a previous checkpoint.json")
    a.add_argument("--max-batches", type=int)
    a.add_argument("--out-dir", required=True, type=Path)
    args = a.parse_args(argv)
    try:
        result = run(_load(args.companies), _load(args.snapshots), _load(args.synonyms), args.batch_size,
                     _load(args.checkpoint), args.max_batches)
        write_outputs(result, args.out_dir)
    except (CareerDiscoveryError, OSError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    r = result["report"]
    print(json.dumps({"complete": r["complete"], "processed": r["processed"], "counts": r["counts"]}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
