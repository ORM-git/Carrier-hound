"""Discovery candidates for custom_or_unknown companies: ranked career-URL guesses per domain, generated offline.
Nothing is fetched. A candidate is a URL to try in the owner's live run, never a claim that the page exists.

Input: pipeline_report.json from scripts.scraper.verified_board_pipeline (read-only; built from the sheet CSV export):

  python -m scripts.scraper.verified_board_pipeline --csv companies.csv --company-col Company --website-col Website \\
      --known-ats-col "Known ATS URL" --source-version sheet-2026-11-30 --checked-at 2026-12-01 --out-dir OUT
  python -m scripts.scraper.custom_connector_scale.discovery --report OUT/pipeline_report.json --out-dir DISC

Per kept domain, candidates in fixed tier order (the live run stops a domain at its first careers page found):
  0 sheet_url    the sheet's own URL, when its path already reads as a careers page
  1 sitemap      /robots.txt (its Sitemap: lines, and politeness), /sitemap.xml, /sitemap_index.xml
  2 common_path  CAREER_PATHS on the site's host
  3 subdomain    https://careers.<root>/, https://jobs.<root>/, only when the site host is the registrable root (or one
                 of those two hosts itself, which then gets only its sibling); see subdomain_guesses()
Domains are ordered by whether they have a tier-0 URL, then by sheet row. A URL already held by an earlier domain is
dropped from later ones and their ranks are renumbered.
Skipped domains get one named reason: ats_found_previously, no_domain, invalid_host, ip_address, third_party_host or
duplicate_domain.

Alternative input: --sheet-csv, the owner's custom_or_unknown export (company_name, url, row_number,
ats_classification). Its ats_classification comes from an earlier crawl the owner ran; a row it marks ats_found:* is
skipped (that company belongs to an ATS lane), every other row is kept and counted by its prior classification.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import ipaddress
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

from scripts.scraper.ats_discovery import _SKIP_HOSTS
from scripts.scraper.seed_proposal import _THIRD_PARTY

SITEMAP_PATHS = ("/robots.txt", "/sitemap.xml", "/sitemap_index.xml")
# shortcut: an agent-picked list of common careers paths, not measured; reorder from the live run's hit rates.
CAREER_PATHS = ("/careers", "/jobs", "/join-us", "/about/careers", "/company/careers", "/work-with-us", "/en/careers")
SUBDOMAINS = ("careers", "jobs")
TIERS = ("sheet_url", "sitemap", "common_path", "subdomain")
SKIP_REASONS = ("ats_found_previously", "no_domain", "invalid_host", "ip_address", "third_party_host", "duplicate_domain")
SHEET_COLUMNS = ("company_name", "url", "row_number", "ats_classification")
_CAREERISH = re.compile(r"career|job|join|hiring|vacanc|opening|work-with", re.IGNORECASE)
_HOST = re.compile(r"^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$")
_FORBIDDEN_OUT = (Path(__file__).resolve().parents[3] / "data", Path(__file__).resolve().parents[3] / ".github")


def _on(host: str, base: str) -> bool:
    return host == base or host.endswith("." + base)


def skip_reason(host: str | None, seen: set[str]) -> str | None:
    if not host:
        return "no_domain"
    try:
        ipaddress.ip_address(host.strip("[]"))
        return "ip_address"
    except ValueError:
        pass
    if not _HOST.match(host):
        return "invalid_host"
    if any(_on(host, b) for b in (*_SKIP_HOSTS, *_THIRD_PARTY)):
        return "third_party_host"
    if apex(host) in seen:
        return "duplicate_domain"
    return None


def apex(host: str) -> str:
    return host[4:] if host.startswith("www.") else host


# shortcut: second-level labels under a 2-letter ccTLD treated as public suffixes (co.in, com.br, co.uk, ...), not the
# full public-suffix list (none is installed); move to one if the live run shows a wrong root.
_SECOND_LEVEL = {"co", "com", "net", "org", "ac", "gov", "edu", "bank", "ltd", "plc", "gen", "firm", "ind", "nic", "res", "or", "ne", "go"}
SUBDOMAIN_SUPPRESSED = ("own_careers_host", "host_not_registrable_root")


def registrable(host: str) -> str:
    labels = apex(host).split(".")
    n = 3 if len(labels) >= 3 and len(labels[-1]) == 2 and labels[-2] in _SECOND_LEVEL else 2
    return ".".join(labels[-n:])


def subdomain_guesses(host: str) -> tuple[list[str], str | None]:
    """The careers./jobs. hosts worth guessing for a site host, and why any were left out.

    Root host (acme.com, www.acme.com, acme.co.in): both guesses. A careers./jobs. host of the root: only its sibling (the
    host itself is already in the candidate set). Any other subdomain (app.acme.ai, acme.hrplatform.com): none, since the
    root may be a hosting platform's, and careers.<platform> would be the platform's own careers page.
    """
    a, root = apex(host), registrable(host)
    if a == root:
        return [f"{s}.{root}" for s in SUBDOMAINS], None
    first, rest = a.split(".", 1)
    if first in SUBDOMAINS and rest == root:
        return [f"{s}.{root}" for s in SUBDOMAINS if s != first], "own_careers_host"
    return [], "host_not_registrable_root"


def companies_from_sheet_csv(path: Path) -> list[dict]:
    """The owner's custom_or_unknown export -> pipeline-report-shaped rows. Read-only; the classification is carried."""
    with path.open(encoding="utf-8-sig", newline="") as fh:
        reader = csv.DictReader(fh)
        missing = [c for c in SHEET_COLUMNS if c not in (reader.fieldnames or [])]
        if missing:
            raise ValueError(f"sheet CSV lacks columns {missing}")
        rows = list(reader)
    out = []
    for r in rows:
        url = (r["url"] or "").strip()
        try:
            host = urlsplit(url).hostname
        except ValueError:
            host = None
        out.append({"source_row": int(r["row_number"]) if r["row_number"].strip().isdigit() else None,
                    "company_name": r["company_name"], "bucket": "custom_or_unknown", "normalized_domain": host,
                    "normalized_website": url or None, "prior_classification": (r["ats_classification"] or "").strip() or None})
    return out


def _prior_group(c: str | None) -> str:
    return "none" if not c else re.sub(r"_\d+$", "", c)  # not_crawled_http_403 -> not_crawled_http


def candidates_for(company: dict) -> list[dict]:
    """Pure: one company (pipeline_report row) -> its ranked candidates. Assumes skip_reason() returned None."""
    domain = company["normalized_domain"].lower()
    site = urlsplit(company.get("normalized_website") or "")
    host = (site.hostname or domain).lower()
    out = []

    def add(tier: str, url: str):
        if url not in {c["url"] for c in out}:
            out.append({"rank": len(out), "tier": tier, "url": url})

    if site.hostname and (_CAREERISH.search(site.path or "") or apex(host).split(".", 1)[0] in SUBDOMAINS):
        add("sheet_url", f"https://{host}{site.path or '/'}")
    for p in SITEMAP_PATHS:
        add("sitemap", f"https://{host}{p}")
    for p in CAREER_PATHS:
        add("common_path", f"https://{host}{p}")
    for g in subdomain_guesses(host)[0]:
        add("subdomain", f"https://{g}/")
    return out


def generate(companies: list[dict]) -> dict:
    kept, skipped, seen = [], [], set()
    for c in sorted((c for c in companies if c.get("bucket") == "custom_or_unknown"), key=lambda c: c.get("source_row", 0)):
        host = (c.get("normalized_domain") or "").strip().lower() or None
        prior = c.get("prior_classification") or ""
        reason = "ats_found_previously" if prior.startswith("ats_found:") else skip_reason(host, seen)
        if reason:
            skipped.append({"source_row": c.get("source_row"), "domain": host, "reason": reason, "prior": prior or None})
            continue
        seen.add(apex(host))
        cands = candidates_for(c)
        kept.append({"source_row": c.get("source_row"), "company": c.get("company_name"), "domain": host,
                     "priority": 0 if cands[0]["tier"] == "sheet_url" else 1, "candidates": cands,
                     "prior": c.get("prior_classification")})
    kept.sort(key=lambda k: (k["priority"], k["source_row"] or 0))
    # One URL is tried once: a later domain (in priority order) drops a URL an earlier domain already holds, then re-ranks.
    seen_urls, cross_dupes = set(), 0
    for k in kept:
        own = [c for c in k["candidates"] if c["url"] not in seen_urls]
        cross_dupes += len(k["candidates"]) - len(own)
        seen_urls.update(c["url"] for c in own)
        k["candidates"] = [{**c, "rank": i} for i, c in enumerate(own)]
    suppressed = dict.fromkeys(SUBDOMAIN_SUPPRESSED, 0)
    for k in kept:
        why = subdomain_guesses(k["domain"])[1]
        if why:
            suppressed[why] += 1
    by_tier = dict.fromkeys(TIERS, 0)
    for k in kept:
        for cand in k["candidates"]:
            by_tier[cand["tier"]] += 1
    summary = {"liveFetch": False, "inputCustomOrUnknown": len(kept) + len(skipped), "domainsWithCandidates": len(kept),
               "skipped": len(skipped), "skippedByReason": {r: sum(1 for s in skipped if s["reason"] == r) for r in SKIP_REASONS},
               "candidates": sum(by_tier.values()), "candidatesByTier": by_tier,
               "domainsWithSheetCareersUrl": sum(1 for k in kept if k["priority"] == 0),
               "crossDomainDuplicatesDropped": cross_dupes, "domainsWithSubdomainGuessesSuppressed": suppressed}
    if any(c.get("prior_classification") for c in companies):
        groups: dict[str, int] = {}
        for k in kept:
            groups[_prior_group(k["prior"])] = groups.get(_prior_group(k["prior"]), 0) + 1
        summary["keptByPriorClassification"] = dict(sorted(groups.items()))
    return {"summary": summary, "domains": kept, "skipped": skipped}


def check_candidate(domain_row: dict, cand: dict) -> str | None:
    """Independent guard: a candidate must be one of the fixed shapes for its domain. Returns the problem, or None."""
    u = urlsplit(cand["url"])
    host = (u.hostname or "").lower()
    site_hosts = {domain_row["domain"], apex(domain_row["domain"]), "www." + apex(domain_row["domain"])}
    if u.scheme != "https":
        return "not https"
    if cand["tier"] not in TIERS:
        return f"unknown tier {cand['tier']}"
    if cand["tier"] == "sheet_url":
        return None if host in site_hosts else "sheet url off-domain"
    if host not in site_hosts and cand["tier"] != "subdomain":
        return f"host {host} is not the company's"
    allowed = {"sitemap": SITEMAP_PATHS, "common_path": CAREER_PATHS, "subdomain": ("/",)}[cand["tier"]]
    if cand["tier"] == "subdomain" and host not in subdomain_guesses(domain_row["domain"])[0]:
        return f"subdomain host {host} is not a guess allowed for {domain_row['domain']}"
    return None if u.path in allowed and not u.query else f"path {u.path} is not in the {cand['tier']} list"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--report", type=Path, help="pipeline_report.json from verified_board_pipeline")
    src.add_argument("--sheet-csv", type=Path, help="owner's custom_or_unknown export (" + ", ".join(SHEET_COLUMNS) + ")")
    ap.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    out = a.out_dir.resolve()
    if any(out == b or b in out.parents for b in _FORBIDDEN_OUT):
        print(f"error: refusing to write into {out}: candidates never go to data/ or .github/", file=sys.stderr)
        return 2
    path = a.report or a.sheet_csv
    companies = json.loads(path.read_text(encoding="utf-8"))["companies"] if a.report else companies_from_sheet_csv(path)
    result = generate(companies)
    result["summary"]["inputSha256"] = hashlib.sha256(path.read_bytes()).hexdigest()
    out.mkdir(parents=True, exist_ok=True)
    (out / "discovery_summary.json").write_text(json.dumps(result["summary"], indent=2, sort_keys=True) + "\n", encoding="utf-8")
    with (out / "discovery_candidates.jsonl").open("w", encoding="utf-8", newline="\n") as fh:
        for row in result["domains"]:
            fh.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")
    (out / "discovery_skipped.json").write_text(json.dumps(result["skipped"], indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result["summary"], sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
