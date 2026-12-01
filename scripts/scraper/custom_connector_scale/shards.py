"""DRAFT crawl shard plan (crawl-shard-v1) for the domains discovery.py keeps from the owner's custom_or_unknown export,
plus the checkpoint/failure ledger (crawl-ledger-v1) an owner-run crawler appends to. Offline: this module plans and
reads ledgers; it never fetches and never runs a crawl. Plan: docs/scraper/crawl-shard-plan.md.

Assignment: domains sorted by (sha256(domain), domain), cut into shards of SHARD_SIZE in that order. The order depends
only on the domain strings, so the same input gives the same shards on any machine.

  python -m scripts.scraper.custom_connector_scale.shards build --sheet-csv EXPORT.csv --out-dir scripts/scraper/custom_connector_scale/crawl_shards
  python -m scripts.scraper.custom_connector_scale.shards pending --shards crawl_shards/shards.jsonl --shard 0 --ledger ledger.jsonl [--retry]
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

from scripts.scraper.custom_connector_scale import discovery, routing

CONTRACT_VERSION = "crawl-shard-v1"
LEDGER_VERSION = "crawl-ledger-v1"
SHARD_SIZE = 50                      # the #937 shard size the live-run plan already uses
WAVES = (("pilot", 2), ("wave_1", 20))  # then waves of WAVE_SHARDS until the end
WAVE_SHARDS = 40
SHARD_KEYS = ("contract_version", "kind", "draft", "enabled", "shard", "shard_count", "wave", "input_sha256", "count", "domains")
# outcome -> retryable. found/not_found/blocked_by_robots are final for the run; the rest are failures a rerun retries.
OUTCOMES = {"found": False, "not_found": False, "blocked_by_robots": False, "deferred": True, "unreachable": True, "error": True}
LEDGER_KEYS = ("ledger", "input_sha256", "shard", "domain", "attempt", "outcome", "retryable", "last_url", "http_status",
               "detail", "at")
MAX_ATTEMPTS = 3


def order_key(domain: str) -> tuple[str, str]:
    return hashlib.sha256(domain.encode("utf-8")).hexdigest(), domain


def wave_of(shard: int) -> str:
    start = 0
    for name, n in WAVES:
        if shard < start + n:
            return name
        start += n
    return f"wave_{2 + (shard - start) // WAVE_SHARDS}"


def build(domains: list[str], input_sha: str | None = None) -> list[dict]:
    if len(set(domains)) != len(domains):
        raise ValueError("duplicate domain in input")
    ordered = sorted(domains, key=order_key)
    count = -(-len(ordered) // SHARD_SIZE)
    return [{"contract_version": CONTRACT_VERSION, "kind": "crawl_shard", "draft": True, "enabled": False, "shard": i,
             "shard_count": count, "wave": wave_of(i), "input_sha256": input_sha,
             "count": len(chunk), "domains": chunk}
            for i, chunk in enumerate(ordered[k:k + SHARD_SIZE] for k in range(0, len(ordered), SHARD_SIZE))]


def validate(shards: list[dict], domains: list[str] | None = None) -> list[str]:
    """Empty means valid. With domains, every input domain must sit in exactly one shard, at its assigned position."""
    bad = []
    for i, s in enumerate(shards):
        if tuple(s) != SHARD_KEYS:
            bad.append(f"shard {i}: keys must be exactly {SHARD_KEYS}")
            continue
        if s["enabled"] is not False or s["draft"] is not True or s["shard"] != i or s["shard_count"] != len(shards) \
                or s["wave"] != wave_of(i) or s["count"] != len(s["domains"]):
            bad.append(f"shard {i}: header wrong (enabled must be false, draft true, index/count/wave consistent)")
    if not bad and domains is not None and [s["domains"] for s in shards] != [s["domains"] for s in build(domains)]:
        bad.append("shards differ from the deterministic assignment of the input domains")
    return bad


def digest(shards: list[dict]) -> str:
    return hashlib.sha256(json.dumps([s["domains"] for s in shards], separators=(",", ":")).encode("utf-8")).hexdigest()


def validate_record(rec: dict, shard: dict) -> list[str]:
    if tuple(rec) != LEDGER_KEYS:
        return [f"keys must be exactly {LEDGER_KEYS}"]
    bad = []
    if rec["ledger"] != LEDGER_VERSION or rec["shard"] != shard["shard"] or rec["input_sha256"] != shard["input_sha256"]:
        bad.append("ledger version, shard or input_sha256 wrong")
    if rec["domain"] not in shard["domains"]:
        bad.append(f"{rec['domain']} is not in shard {shard['shard']}")
    if rec["outcome"] not in OUTCOMES or rec["retryable"] is not OUTCOMES.get(rec["outcome"]):
        bad.append(f"outcome {rec['outcome']!r} or retryable wrong")
    if not isinstance(rec["attempt"], int) or isinstance(rec["attempt"], bool) or rec["attempt"] < 1:
        bad.append("attempt must be an int >= 1")
    return bad


def latest(shard: dict, records: list[dict]) -> dict[str, dict]:
    """Append-only ledger: the last valid record per domain wins. Invalid records raise; a bad ledger is not guessed at."""
    out = {}
    for n, rec in enumerate(records):
        bad = validate_record(rec, shard)
        if bad:
            raise ValueError(f"ledger record {n}: {'; '.join(bad)}")
        out[rec["domain"]] = rec
    return out


def pending(shard: dict, records: list[dict]) -> list[str]:
    """Resume: domains with no ledger record yet, in shard order. Anything recorded (pass or fail) is not redone here."""
    done = latest(shard, records)
    return [d for d in shard["domains"] if d not in done]


def retry(shard: dict, records: list[dict]) -> list[str]:
    """Failure replay: only domains whose latest record is a retryable failure below MAX_ATTEMPTS."""
    last = latest(shard, records)
    return [d for d in shard["domains"] if d in last and last[d]["retryable"] and last[d]["attempt"] < MAX_ATTEMPTS]


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(x) for x in path.read_text(encoding="utf-8").splitlines() if x.strip()] if path.exists() else []


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--sheet-csv", required=True, type=Path)
    b.add_argument("--out-dir", required=True, type=Path)
    p = sub.add_parser("pending")
    p.add_argument("--shards", required=True, type=Path)
    p.add_argument("--shard", required=True, type=int)
    p.add_argument("--ledger", required=True, type=Path)
    p.add_argument("--retry", action="store_true", help="list retryable failures instead of unstarted domains")
    a = ap.parse_args(argv)
    if a.cmd == "pending":
        shard = read_jsonl(a.shards)[a.shard]
        print("\n".join((retry if a.retry else pending)(shard, read_jsonl(a.ledger))))
        return 0
    if routing._refuse(a.out_dir):
        print(f"error: refusing to write into {a.out_dir}: drafts never go to data/, scripts/config/ or .github/", file=sys.stderr)
        return 2
    sha = hashlib.sha256(a.sheet_csv.read_bytes()).hexdigest()
    domains = [k["domain"] for k in discovery.generate(discovery.companies_from_sheet_csv(a.sheet_csv))["domains"]]
    shards = build(domains, sha)
    a.out_dir.mkdir(parents=True, exist_ok=True)
    with (a.out_dir / "shards.jsonl").open("w", encoding="utf-8", newline="\n") as fh:
        for s in shards:
            fh.write(json.dumps(s, ensure_ascii=False) + "\n")
    waves: dict[str, list[int]] = {}
    for s in shards:
        waves.setdefault(s["wave"], []).append(s["shard"])
    plan = {"contract_version": CONTRACT_VERSION, "input_sha256": sha, "live_fetch": False, "executed": False,
            "domains": len(domains), "shard_size": SHARD_SIZE, "shard_count": len(shards),
            "last_shard_size": shards[-1]["count"], "assignment": "sorted by (sha256(domain), domain), cut every 50",
            "domains_digest": digest(shards),
            "waves": {w: {"shards": [ids[0], ids[-1]], "domains": sum(shards[i]["count"] for i in ids)} for w, ids in waves.items()}}
    routing._dump(a.out_dir / "shard_plan.json", plan)
    print(json.dumps({k: plan[k] for k in ("domains", "shard_count", "last_shard_size", "domains_digest")}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
