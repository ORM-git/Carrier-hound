"""Custom career-page connector (contractVersion custom-connector-v1): fixed-rule extraction of job postings from
company career pages that are not on a supported ATS. No AI or LLM extraction, ever.

Inputs are a declared site profile and pages the caller has already fetched (fixtures in this PR). This module has no
HTTP client: it never fetches. It produces (1) a politeness plan the engine would follow and (2) normalized job rows
with per-field extraction evidence.

Flag: CUSTOM_CONNECTOR_ENABLED unset or not "true" makes run() inert (it returns {"status": "inert"} and touches
nothing). No runtime path imports this package; the engine's behavior is unchanged.

Strategies, in fixed priority order (a profile may disable one, never reorder them):
  1. jsonld   schema.org JobPosting blocks in <script type="application/ld+json"> (objects, arrays, @graph)
  2. sitemap  <loc> URLs in the declared sitemap whose path starts with a declared job prefix; fields come from each
              fetched job page through the profile's declared sitemap.fields selectors
  3. html     declared item selector on listing pages, with declared field selectors inside each item
The first strategy that yields at least one job is used; the others are recorded as also matched or not, never merged.
No matching strategy, or no profile at all, gives unsupported with the reason. Nothing is guessed.

Rows use the engine's key names (fetchers.build_normalized_job) but only for fields the page states: a missing
location, salary or date is left out, never defaulted ("Remote", "USD", now). Board identity: source "custom",
evidence.board = the profile's bare token, source_id "custom:<token>".

Politeness: robots.txt is parsed per RFC 9309 (group for our user-agent token, else "*"; longest match wins, Allow wins
a tie; * and $ wildcards; 4xx other than 429 = no restrictions; 429, 5xx or unreachable = disallow all). Disallowed or off-origin URLs get no
fetch entry. The per-host interval is the largest of the default, robots crawl-delay and the profile's (stricter-only)
override. Every entry carries the identifiable user-agent. Conditional GET is planned only when the profile declares
etag support and a prior validator is supplied.

Owner-gated, NOT claimed here: any live fetch, enabling the flag, wiring into the engine, and real-site verification.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from defusedxml import ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlsplit

CONTRACT_VERSION = "custom-connector-v1"
FLAG = "CUSTOM_CONNECTOR_ENABLED"
UA_TOKEN = "CareerMonkeBot"
USER_AGENT = f"{UA_TOKEN}/1.0 (custom career-page connector; owner-configured contact)"
DEFAULT_MIN_INTERVAL_SECONDS = 5.0
DEFAULT_MAX_REQUESTS_PER_RUN = 50
MAX_SITEMAP_BYTES = 2_000_000
STRATEGIES = ("jsonld", "sitemap", "html")
SOURCE, SOURCE_TYPE = "custom", "custom_career_page"
# Keys build_normalized_job also emits; only stated values are ever filled.
ROW_KEYS = ("company", "company_slug", "canonical_domain", "title", "location", "description", "apply_url", "source_url",
            "posted_at", "salary_text", "salary_min", "salary_max", "currency", "salary_period", "source", "source_type",
            "source_id", "source_job_id")
FIELD_KEYS = ("title", "location", "description", "apply_url", "posted_at", "salary_min", "salary_max", "currency",
              "salary_period", "source_job_id")
PROFILE_KEYS = {"contractVersion", "provider", "board", "company", "origin", "startUrls", "pagination", "strategies",
                "sitemap", "html", "politeness", "conditionalGet", "note"}
POLITENESS_KEYS = {"minIntervalSeconds", "maxRequestsPerRun"}


class ProfileError(ValueError):
    pass


def enabled(env: dict[str, str] | None = None) -> bool:
    return (os.environ if env is None else env).get(FLAG, "").strip().lower() == "true"


# ---- profile -------------------------------------------------------------------------------------------------------

def check_profile(p: Any) -> dict[str, Any]:
    if not isinstance(p, dict) or p.get("contractVersion") != CONTRACT_VERSION:
        raise ProfileError(f"profile contractVersion must be {CONTRACT_VERSION!r}")
    extra = set(p) - PROFILE_KEYS
    if extra:
        raise ProfileError(f"unknown profile keys {sorted(extra)} (no override may loosen politeness)")
    if p.get("provider") != SOURCE:
        raise ProfileError("provider must be 'custom'")
    board = str(p.get("board") or "")
    if not board or board != board.lower() or any(c in board for c in ":/ \t"):
        raise ProfileError("board must be a lowercased bare token")
    origin = urlsplit(str(p.get("origin") or ""))
    if origin.scheme != "https" or not origin.netloc or origin.path not in ("", "/"):
        raise ProfileError("origin must be an https scheme://host")
    if not p.get("startUrls") or not all(_same_origin(u, p["origin"]) for u in p["startUrls"]):
        raise ProfileError("startUrls must be non-empty and on the profile origin")
    order = p.get("strategies") or list(STRATEGIES)
    if [s for s in STRATEGIES if s in order] != order or not order:
        raise ProfileError(f"strategies must be a non-empty subset of {STRATEGIES} in that order")
    if "sitemap" in order and not (isinstance(p.get("sitemap"), dict) and p["sitemap"].get("url") and p["sitemap"].get("jobPathPrefixes")
                                   and isinstance(p["sitemap"].get("fields"), dict)):
        raise ProfileError("sitemap strategy needs sitemap.url, sitemap.jobPathPrefixes and sitemap.fields")
    if "html" in order and not (isinstance(p.get("html"), dict) and p["html"].get("item") and isinstance(p["html"].get("fields"), dict)):
        raise ProfileError("html strategy needs html.item and html.fields")
    pol = p.get("politeness") or {}
    if set(pol) - POLITENESS_KEYS:
        raise ProfileError(f"unknown politeness keys {sorted(set(pol) - POLITENESS_KEYS)}")
    if "minIntervalSeconds" in pol and not (isinstance(pol["minIntervalSeconds"], (int, float)) and pol["minIntervalSeconds"] >= DEFAULT_MIN_INTERVAL_SECONDS):
        raise ProfileError(f"politeness.minIntervalSeconds may only be stricter (>= {DEFAULT_MIN_INTERVAL_SECONDS})")
    if "maxRequestsPerRun" in pol and not (isinstance(pol["maxRequestsPerRun"], int) and 1 <= pol["maxRequestsPerRun"] <= DEFAULT_MAX_REQUESTS_PER_RUN):
        raise ProfileError(f"politeness.maxRequestsPerRun may only be stricter (1..{DEFAULT_MAX_REQUESTS_PER_RUN})")
    pag = p.get("pagination") or {"kind": "none"}
    if pag.get("kind") not in ("none", "query_param") or (pag["kind"] == "query_param" and not (
            pag.get("param") and isinstance(pag.get("maxPages"), int) and 1 <= pag["maxPages"] <= 20)):
        raise ProfileError("pagination must be {kind:none} or {kind:query_param, param, start?, maxPages 1..20}")
    if p.get("conditionalGet", "none") not in ("etag", "none"):
        raise ProfileError("conditionalGet must be etag or none")
    return p


def _same_origin(url: str, origin: str) -> bool:
    a, b = urlsplit(url), urlsplit(origin)
    return (a.scheme, a.netloc.lower()) == (b.scheme, b.netloc.lower())


# ---- robots.txt (RFC 9309) -----------------------------------------------------------------------------------------

class Robots:
    def __init__(self, status: int | None, body: str = "") -> None:
        self.status, self.rules, self.crawl_delay, self.group = status, [], None, None
        if status is None or status >= 500 or status == 429:
            # unreachable, server error or 429 Too Many Requests: assume complete disallow (RFC 9309)
            self.mode = "disallow_all"
            return
        if 400 <= status < 500:
            self.mode = "allow_all"  # other 4xx (not 429): robots file absent, no restrictions
            return
        self.mode = "rules"
        groups, current, in_rules = [], None, False
        for raw in body.splitlines():
            line = raw.split("#", 1)[0].strip()
            if ":" not in line:
                continue
            key, val = (x.strip() for x in line.split(":", 1))
            key = key.lower()
            if key == "user-agent":
                if current is None or in_rules:
                    current, in_rules = {"agents": [], "rules": [], "delay": None}, False
                    groups.append(current)
                current["agents"].append(val.lower())
            elif current is not None and key in ("allow", "disallow"):
                in_rules = True
                if val:
                    current["rules"].append((key == "allow", val))
            elif current is not None and key == "crawl-delay":
                in_rules = True
                try:
                    current["delay"] = float(val)
                except ValueError:
                    pass
        mine = [g for g in groups if UA_TOKEN.lower() in g["agents"]]
        star = [g for g in groups if "*" in g["agents"]]
        chosen = mine or star
        self.group = UA_TOKEN if mine else ("*" if star else None)
        for g in chosen:
            self.rules += g["rules"]
            if g["delay"] is not None:
                self.crawl_delay = max(self.crawl_delay or 0.0, g["delay"])

    @staticmethod
    def _match(pattern: str, path: str) -> bool:
        rx = re.escape(pattern).replace(r"\*", ".*")
        rx = rx[:-2] + "$" if rx.endswith(r"\$") else rx
        return re.match(rx, path) is not None

    def allows(self, url: str) -> tuple[bool, str]:
        if self.mode == "disallow_all":
            return False, f"robots.txt unavailable (status {self.status}): disallow all"
        if self.mode == "allow_all":
            return True, f"robots.txt absent (status {self.status}): no restrictions"
        parts = urlsplit(url)
        path = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
        best = None
        for allow, pattern in self.rules:
            if self._match(pattern, path) and (best is None or len(pattern) > len(best[1]) or (len(pattern) == len(best[1]) and allow)):
                best = (allow, pattern)
        if best is None:
            return True, "no matching robots rule"
        return best[0], f"{'Allow' if best[0] else 'Disallow'}: {best[1]} (group {self.group})"


# ---- politeness plan -----------------------------------------------------------------------------------------------

def target_urls(profile: dict[str, Any], sitemap_xml: str | None = None) -> list[str]:
    urls = []
    pag = profile.get("pagination") or {"kind": "none"}
    for u in profile["startUrls"]:
        urls.append(u)
        if pag["kind"] == "query_param":
            start = int(pag.get("start", 1))
            sep = "&" if "?" in u else "?"
            urls += [f"{u}{sep}{pag['param']}={n}" for n in range(start + 1, start + pag["maxPages"])]
    if "sitemap" in (profile.get("strategies") or STRATEGIES) and profile.get("sitemap"):
        urls.append(profile["sitemap"]["url"])
        if sitemap_xml is not None:
            urls += sitemap_job_urls(profile, sitemap_xml)
    seen, out = set(), []
    for u in urls:
        if u not in seen:
            seen.add(u)
            out.append(u)
    return out


def plan(profile: dict[str, Any], robots: Robots, urls: list[str], validators: dict[str, str] | None = None) -> dict[str, Any]:
    check_profile(profile)
    pol = profile.get("politeness") or {}
    interval = max(DEFAULT_MIN_INTERVAL_SECONDS, robots.crawl_delay or 0.0, float(pol.get("minIntervalSeconds", 0)))
    cap = int(pol.get("maxRequestsPerRun", DEFAULT_MAX_REQUESTS_PER_RUN))
    robots_url = urljoin(profile["origin"], "/robots.txt")
    entries, blocked, deferred = [], [], []
    for url in urls:
        if not _same_origin(url, profile["origin"]):
            blocked.append({"url": url, "reason": "off_origin: not on the profile origin"})
            continue
        allowed, rule = robots.allows(url)  # rule: robots
        if not allowed:
            blocked.append({"url": url, "reason": f"robots: {rule}"})
            continue
        if len(entries) >= cap:
            deferred.append({"url": url, "reason": f"maxRequestsPerRun {cap} reached; next run"})
            continue
        etag = (validators or {}).get(url)
        entries.append({"order": len(entries), "url": url, "method": "GET", "userAgent": USER_AGENT,
                        "notBeforeOffsetSeconds": round(len(entries) * interval, 3), "robotsRule": rule,
                        "conditional": {"If-None-Match": etag} if profile.get("conditionalGet") == "etag" and etag else None})
    return {"contractVersion": CONTRACT_VERSION, "host": urlsplit(profile["origin"]).netloc, "userAgent": USER_AGENT,
            "robots": {"url": robots_url, "status": robots.status, "mode": robots.mode, "group": robots.group,
                       "crawlDelaySeconds": robots.crawl_delay},
            "rateLimit": {"perHostMinIntervalSeconds": interval, "maxRequestsPerRun": cap,
                          "sources": {"default": DEFAULT_MIN_INTERVAL_SECONDS, "robotsCrawlDelay": robots.crawl_delay,
                                      "profile": pol.get("minIntervalSeconds")}},
            "fetch": entries, "blocked": blocked, "deferred": deferred, "liveFetch": False}


# ---- tiny HTML tree + selectors ------------------------------------------------------------------------------------

class _Node:
    __slots__ = ("tag", "attrs", "children", "parent", "text")

    def __init__(self, tag: str, attrs: dict[str, str], parent: "_Node | None") -> None:
        self.tag, self.attrs, self.children, self.parent, self.text = tag, attrs, [], parent, []

    def all_text(self) -> str:
        parts = list(self.text)
        for c in self.children:
            parts.append(c.all_text())
        return " ".join(" ".join(parts).split())


class _Tree(HTMLParser):
    VOID = {"br", "img", "meta", "link", "input", "hr", "source", "area", "base", "col", "embed", "param", "track", "wbr"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = self.cur = _Node("#root", {}, None)
        self.scripts: list[tuple[dict[str, str], str]] = []
        self._script: dict[str, str] | None = None

    def handle_starttag(self, tag, attrs):
        a = {k: (v or "") for k, v in attrs}
        if tag == "script":
            self._script = a
            self.scripts.append((a, ""))
            return
        node = _Node(tag, a, self.cur)
        self.cur.children.append(node)
        if tag not in self.VOID:
            self.cur = node

    def handle_endtag(self, tag):
        if tag == "script":
            self._script = None
            return
        n = self.cur
        while n is not None and n.tag != tag:
            n = n.parent
        if n is not None and n.parent is not None:
            self.cur = n.parent

    def handle_data(self, data):
        if self._script is not None:
            a, body = self.scripts[-1]
            self.scripts[-1] = (a, body + data)
        elif data.strip():
            self.cur.text.append(data)


def parse_html(text: str) -> _Tree:
    t = _Tree()
    t.feed(text)
    t.close()
    return t


def _simple_match(node: _Node, simple: str) -> bool:
    m = re.fullmatch(r"([a-z0-9]*)((?:[.#][\w-]+)*)((?:\[[\w-]+(?:=[^\]]*)?\])*)", simple)
    if not m:
        raise ProfileError(f"unsupported selector part {simple!r}")
    tag, quals, attrs = m.groups()
    if tag and node.tag != tag:
        return False
    for kind, val in re.findall(r"([.#])([\w-]+)", quals):
        if kind == "." and val not in node.attrs.get("class", "").split():
            return False
        if kind == "#" and node.attrs.get("id") != val:
            return False
    for name, _, val in re.findall(r"\[([\w-]+)(=([^\]]*))?\]", attrs):
        if name not in node.attrs or (val and node.attrs[name] != val.strip("'\"")):
            return False
    return True


def _walk(node: _Node):
    for c in node.children:
        yield c
        yield from _walk(c)


def select(root: _Node, selector: str) -> list[_Node]:
    """Descendant selectors of tag, .class, #id, [attr] or [attr=value] parts. Nothing else."""
    current = [root]
    for part in selector.split():
        nxt, seen = [], set()
        for base in current:
            for n in _walk(base):
                if id(n) not in seen and _simple_match(n, part):
                    seen.add(id(n))
                    nxt.append(n)
        current = nxt
    return current


def select_value(root: _Node, rule: str) -> str | None:
    """'selector' gives text; 'selector@attr' gives an attribute. Empty or missing -> None."""
    sel, _, attr = rule.partition("@")
    hits = select(root, sel.strip()) if sel.strip() else [root]
    if not hits:
        return None
    val = hits[0].attrs.get(attr) if attr else hits[0].all_text()
    return val.strip() if val and val.strip() else None


# ---- strategies ----------------------------------------------------------------------------------------------------

def _jobpostings(obj: Any) -> list[dict[str, Any]]:
    if isinstance(obj, list):
        return [x for o in obj for x in _jobpostings(o)]
    if not isinstance(obj, dict):
        return []
    found = []
    t = obj.get("@type")
    if t == "JobPosting" or (isinstance(t, list) and "JobPosting" in t):
        found.append(obj)
    if "@graph" in obj:
        found += _jobpostings(obj["@graph"])
    return found


def _location(jp: dict[str, Any]) -> tuple[str | None, str | None]:
    locs = jp.get("jobLocation")
    locs = locs if isinstance(locs, list) else [locs] if locs else []
    names = []
    for loc in locs:
        addr = (loc or {}).get("address") if isinstance(loc, dict) else None
        if isinstance(addr, dict):
            country = addr.get("addressCountry")
            country = country.get("name") if isinstance(country, dict) else country
            parts = [addr.get("addressLocality"), addr.get("addressRegion"), country]
            name = ", ".join(str(x).strip() for x in parts if x and str(x).strip())
            if name:
                names.append(name)
    if names:
        return "; ".join(names), "JobPosting.jobLocation.address"
    if str(jp.get("jobLocationType") or "").upper() == "TELECOMMUTE":
        return "Remote", "JobPosting.jobLocationType=TELECOMMUTE"
    return None, None


def extract_jsonld(page_url: str, html: str) -> list[dict[str, Any]]:
    tree = parse_html(html)
    out = []
    for attrs, body in tree.scripts:
        if attrs.get("type", "").lower() != "application/ld+json":
            continue
        try:
            data = json.loads(body)
        except json.JSONDecodeError:
            continue  # a broken block is skipped, never repaired
        for jp in _jobpostings(data):
            f, ev = {}, {}

            def put(key, val, rule):
                if val is not None and str(val).strip() != "":
                    f[key] = val.strip() if isinstance(val, str) else val
                    ev[key] = {"strategy": "jsonld", "rule": rule, "page": page_url}
            put("title", jp.get("title"), "JobPosting.title")
            put("description", jp.get("description"), "JobPosting.description")
            put("apply_url", jp.get("url") and urljoin(page_url, jp["url"]), "JobPosting.url")
            put("posted_at", jp.get("datePosted"), "JobPosting.datePosted")
            loc, rule = _location(jp)
            put("location", loc, rule)
            ident = jp.get("identifier")
            put("source_job_id", ident.get("value") if isinstance(ident, dict) else ident, "JobPosting.identifier.value")
            sal = jp.get("baseSalary")
            if isinstance(sal, dict):
                put("currency", sal.get("currency"), "JobPosting.baseSalary.currency")
                v = sal.get("value") if isinstance(sal.get("value"), dict) else {}
                put("salary_min", _num(v.get("minValue", v.get("value"))), "JobPosting.baseSalary.value.minValue")
                put("salary_max", _num(v.get("maxValue", v.get("value"))), "JobPosting.baseSalary.value.maxValue")
                put("salary_period", v.get("unitText"), "JobPosting.baseSalary.value.unitText")
            out.append({"fields": f, "evidence": ev})
    return out


def _num(v: Any) -> float | None:
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if x > 0 else None


def sitemap_job_urls(profile: dict[str, Any], sitemap_xml: str) -> list[str]:
    if len(sitemap_xml.encode("utf-8")) > MAX_SITEMAP_BYTES or "<!DOCTYPE" in sitemap_xml.upper() or "<!ENTITY" in sitemap_xml.upper():
        raise ProfileError("sitemap refused: too large or declares a DOCTYPE/ENTITY")
    root = ET.fromstring(sitemap_xml)
    locs = [el.text.strip() for el in root.iter() if el.tag.rsplit("}", 1)[-1] == "loc" and el.text]
    prefixes = profile["sitemap"]["jobPathPrefixes"]
    # Off-origin matches are kept here so the plan names them as blocked (off_origin) instead of dropping them silently.
    return [u for u in locs if any(urlsplit(u).path.startswith(px) for px in prefixes)]


def _fields_by_rules(root: _Node, rules: dict[str, str], strategy: str, page_url: str) -> dict[str, Any]:
    f, ev = {}, {}
    for key, rule in rules.items():
        if key not in FIELD_KEYS:
            raise ProfileError(f"{strategy}.fields has unknown field {key!r}")
        val = select_value(root, rule)
        if key == "apply_url" and val:
            val = urljoin(page_url, val)
        if key in ("salary_min", "salary_max"):
            val = _num(val)
        if val is not None:
            f[key] = val
            ev[key] = {"strategy": strategy, "rule": rule, "page": page_url}
    return {"fields": f, "evidence": ev}


def extract_sitemap(profile: dict[str, Any], pages: dict[str, str]) -> tuple[list[dict[str, Any]], list[str]]:
    xml = pages.get(profile["sitemap"]["url"])
    if xml is None:
        return [], []
    out, missing = [], []
    for url in sitemap_job_urls(profile, xml):
        if url not in pages:
            missing.append(url)  # planned (or blocked) but not fetched: no row
            continue
        row = _fields_by_rules(parse_html(pages[url]).root, profile["sitemap"]["fields"], "sitemap", url)
        row["fields"].setdefault("apply_url", url)
        row["evidence"].setdefault("apply_url", {"strategy": "sitemap", "rule": "sitemap <loc>", "page": profile["sitemap"]["url"]})
        out.append(row)
    return out, missing


def extract_html(profile: dict[str, Any], pages: dict[str, str], listing_urls: list[str]) -> list[dict[str, Any]]:
    out = []
    for url in listing_urls:
        if url not in pages:
            continue
        for item in select(parse_html(pages[url]).root, profile["html"]["item"]):
            row = _fields_by_rules(item, profile["html"]["fields"], "html", url)
            if row["fields"]:
                out.append(row)
    return out


# ---- normalization and the site run --------------------------------------------------------------------------------

def normalize(profile: dict[str, Any], raw: dict[str, Any]) -> dict[str, Any] | None:
    f, ev = dict(raw["fields"]), dict(raw["evidence"])
    if not f.get("title") or not f.get("apply_url"):
        return None  # a row needs a stated title and a URL to apply; nothing is invented
    if "source_job_id" not in f:
        f["source_job_id"] = urlsplit(f["apply_url"]).path.rstrip("/").rsplit("/", 1)[-1] or f["apply_url"]
        ev["source_job_id"] = {"strategy": ev["apply_url"]["strategy"], "rule": "last path segment of apply_url (derived)",
                               "page": ev["apply_url"]["page"]}
    company = profile.get("company") or {}
    row = {"company": company.get("name"), "company_slug": company.get("slug") or profile["board"],
           "canonical_domain": company.get("canonical_domain"), "source": SOURCE, "source_type": SOURCE_TYPE,
           "source_id": f"{SOURCE}:{profile['board']}", "source_url": f["apply_url"], **f}
    row = {k: v for k, v in row.items() if v is not None}
    for k, src in (("company", "name"), ("company_slug", "slug"), ("canonical_domain", "canonical_domain")):
        if k in row:
            ev[k] = {"strategy": "profile", "rule": f"profile.company.{src}", "page": None}
    for k in ("source", "source_type", "source_id", "source_url"):
        ev[k] = {"strategy": "profile", "rule": "board identity" if k != "source_url" else "copy of apply_url", "page": None}
    return {"row": row, "evidence": ev}


def extract_site(profile: dict[str, Any] | None, pages: dict[str, str], robots: Robots | None = None,
                 validators: dict[str, str] | None = None) -> dict[str, Any]:
    """Pure: a profile plus already-fetched pages -> plan, rows and an extraction report."""
    if profile is None:
        return {"contractVersion": CONTRACT_VERSION, "status": "unsupported", "reason": "no site profile: unknown sites are never scraped",
                "jobs": [], "liveFetch": False}
    check_profile(profile)
    order = profile.get("strategies") or list(STRATEGIES)
    robots = robots or Robots(404)
    sitemap_xml = pages.get(profile["sitemap"]["url"]) if profile.get("sitemap") else None
    pl = plan(profile, robots, target_urls(profile, sitemap_xml), validators)
    allowed = {e["url"] for e in pl["fetch"]}
    usable = {u: body for u, body in pages.items() if u in allowed}  # a page the plan would not fetch is never read
    listing = [u for u in target_urls(profile) if u != (profile.get("sitemap") or {}).get("url")]
    results, notes = {}, {}
    if "jsonld" in order:
        results["jsonld"] = [r for u in listing + sorted(set(usable) - set(listing)) if u in usable for r in extract_jsonld(u, usable[u])]
    if "sitemap" in order:
        results["sitemap"], missing = extract_sitemap(profile, usable)
        notes["sitemapUrlsNotFetched"] = [u for u in missing if u in allowed]  # blocked ones are named in plan.blocked
    if "html" in order:
        results["html"] = extract_html(profile, usable, listing)
    chosen = next((s for s in order if results.get(s)), None)
    report_base = {"contractVersion": CONTRACT_VERSION, "provider": SOURCE, "board": profile["board"], "plan": pl,
                   "strategyOrder": order, "strategyMatches": {s: len(results.get(s, [])) for s in order}, "liveFetch": False, **notes}
    if chosen is None:
        return {**report_base, "status": "unsupported", "reason": "no declared strategy matched any fetched page", "jobs": []}
    jobs, dropped = [], 0
    for raw in results[chosen]:
        n = normalize(profile, raw)
        if n is None:
            dropped += 1
        else:
            jobs.append(n)
    filled = {k: sum(1 for j in jobs if k in j["row"]) for k in FIELD_KEYS}
    return {**report_base, "status": "extracted", "strategyUsed": chosen, "jobs": jobs,
            "report": {"jobsFound": len(jobs), "droppedWithoutTitleOrUrl": dropped, "fieldsFilled": filled,
                       "fieldsAbsent": {k: len(jobs) - v for k, v in filled.items()}}}


def run(profile: dict[str, Any] | None, pages: dict[str, str], robots: Robots | None = None,
        env: dict[str, str] | None = None) -> dict[str, Any]:
    """The only entry a future engine wiring would call. Inert unless the flag is on."""
    if not enabled(env):
        return {"contractVersion": CONTRACT_VERSION, "status": "inert", "reason": f"{FLAG} is not 'true'", "jobs": []}
    return extract_site(profile, pages, robots)


# ---- fixture bundle CLI (offline) ----------------------------------------------------------------------------------

def load_site_fixture(site_dir: Path) -> tuple[dict[str, Any] | None, dict[str, str], Robots, dict[str, str]]:
    site = json.loads((site_dir / "site.json").read_text(encoding="utf-8"))
    profile_path = site_dir / "profile.json"
    profile = json.loads(profile_path.read_text(encoding="utf-8")) if profile_path.exists() else None
    pages = {u: (site_dir / f).read_text(encoding="utf-8") for u, f in site.get("pages", {}).items()}
    rb = site.get("robots") or {"status": 404}
    robots = Robots(rb.get("status"), (site_dir / rb["file"]).read_text(encoding="utf-8") if rb.get("file") else "")
    return profile, pages, robots, site.get("validators") or {}


def summarize(result: dict[str, Any]) -> str:
    lines = [f"site {result.get('board', '?')}: {result['status']}" + (f" ({result['reason']})" if result.get("reason") else "")]
    if result["status"] == "extracted":
        r = result["report"]
        lines.append(f"strategy used: {result['strategyUsed']} (matches: {result['strategyMatches']})")
        lines.append(f"jobs found: {r['jobsFound']}; fields filled: {r['fieldsFilled']}; fields absent: {r['fieldsAbsent']}")
    if "plan" in result:
        p = result["plan"]
        lines.append(f"plan: {len(p['fetch'])} fetch, {len(p['blocked'])} blocked, {len(p['deferred'])} deferred; "
                     f"interval {p['rateLimit']['perHostMinIntervalSeconds']}s; UA {p['userAgent']}")
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline fixture run of the custom career-page connector (never fetches).")
    ap.add_argument("--site-dir", required=True, type=Path, action="append")
    ap.add_argument("--out", type=Path, help="write the JSON results here")
    a = ap.parse_args(argv)
    results = []
    for d in a.site_dir:
        profile, pages, robots, validators = load_site_fixture(d)
        results.append(extract_site(profile, pages, robots, validators))
        sys.stdout.write(summarize(results[-1]))
    if a.out:
        a.out.write_text(json.dumps(results, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
