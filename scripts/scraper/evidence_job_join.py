"""Offline evidence-to-jobs join for the Python lane (consumes #970's offline_fetch_evidence output). Dry run only.

Three steps, each writing only into a caller-chosen --out-dir. There is no apply path, no DB client and no network
code, and no run path imports this module.
  resolve   board identity (DECIDED 1 Dec): evidence carries source=<provider>, board=<bare token>; jobs.source_id
            is <provider>:<token>, compared lowercased, exact (row 80 consumer rule; a neighbour board never matches).
  map       #970 seen_events.jsonl + job_fetch_evidence.jsonl + a supplied jobs export for ONE board -> job key -> jobs.id.
  classify  supplied Workable/Recruitee sample export -> what completeness evidence it can provide (unknown if none).
A mapping file or classification is never live persistence, expiry input or owner approval.

  python -m scripts.scraper.evidence_job_join map --evidence E.jsonl --seen S.jsonl --jobs jobs.json \
      --source greenhouse --board acme --out-dir out/
  python -m scripts.scraper.evidence_job_join classify --provider workable [--sample s.json] \
      --started-at 2026-12-01T00:00:00Z --finished-at 2026-12-01T00:01:00Z --out-dir out/
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from scripts.scraper import offline_fetch_evidence as ofe

CONTRACT_VERSION = "evidence-job-join-offline-v1"
UNSAMPLED_PROVIDERS = ("workable", "recruitee")
# shortcut: shapes are guesses until owner-supplied real exports exist; extend these when a real sample shows other keys.
SAMPLE_LIST_KEYS = {"workable": ("results", "jobs"), "recruitee": ("offers",)}
SAMPLE_ID_KEYS = {"workable": "shortcode", "recruitee": "id"}
TOTAL_PATHS = (("total",), ("meta", "total"))


class BoardIdentityError(ValueError):
    def __init__(self, code: str, detail: str):
        super().__init__(f"{code}: {detail}")
        self.code = code


def canonical_source_id(provider: str | None, token: str | None) -> str:
    """(provider, bare token) -> lowercased '<provider>:<token>', the row 80 consumer's derivation."""
    if not provider or not str(provider).strip():
        raise BoardIdentityError("missing_provider", f"token {token!r} is ambiguous without its provider")
    p = str(provider).strip().lower()
    if p not in ofe.PROVIDERS:
        raise BoardIdentityError("unknown_provider", repr(provider))
    t = str(token or "").strip()
    if not t or any(c in t for c in ":/ \t"):
        raise BoardIdentityError("board_not_bare_token", f"{token!r} for {p}")
    return f"{p}:{t.lower()}"


def split_source_id(source_id: str | None) -> tuple[str, str]:
    """'<provider>:<token>' -> (provider, token), both lowercased. Fails closed on anything else."""
    provider, sep, token = str(source_id or "").partition(":")
    if not sep:
        raise BoardIdentityError("missing_provider", f"source_id {source_id!r} has no provider prefix")
    canonical = canonical_source_id(provider, token)
    return tuple(canonical.split(":", 1))  # type: ignore[return-value]


def validate_evidence_row(row: dict[str, Any]) -> str:
    """A #970 evidence row must carry source=<provider name>, board=<bare token>. Returns its canonical source_id."""
    payload = row.get("payload") or {}
    return canonical_source_id(payload.get("source"), payload.get("board"))


def _read_jsonl(path: Path) -> list[dict[str, Any]]:
    return [json.loads(line) for line in Path(path).read_text(encoding="utf-8").splitlines() if line.strip()]


def map_job_keys(evidence_rows: list[dict[str, Any]], seen_rows: list[dict[str, Any]], jobs: list[dict[str, Any]],
                 source: str, board: str) -> dict[str, Any]:
    """Resolve seen job keys of ONE board to jobs.id via (canonical source_id, source_job_id). Pure."""
    target = canonical_source_id(source, board)
    provider = target.split(":", 1)[0]
    refs = set()
    for row in evidence_rows:
        if validate_evidence_row(row) == target:  # every row is validated; violations raise, never re-resolved
            refs.add(row["provisional"]["fetchRef"])
    if not refs:
        raise BoardIdentityError("no_evidence_for_board", target)
    keys = sorted({r["provisional"]["jobKey"] for r in seen_rows
                   if r["provisional"]["fetchRef"] in refs and str(r["provisional"]["source"]).lower() == provider})
    ids_by_key: dict[str, set[str]] = {}
    for j in jobs:
        if str(j.get("source_id") or "").lower() == target and str(j.get("source") or "").lower() == provider and j.get("id"):
            ids_by_key.setdefault(j.get("source_job_id"), set()).add(str(j["id"]))
    mapped = {k: next(iter(ids_by_key[k])) for k in keys if len(ids_by_key.get(k, ())) == 1}
    unmapped = [k for k in keys if k not in ids_by_key]
    ambiguous = {k: sorted(ids_by_key[k]) for k in keys if len(ids_by_key.get(k, ())) > 1}
    return {
        "contractVersion": CONTRACT_VERSION, "mode": "dry_run", "source": provider, "board": board,
        "canonicalSourceId": target, "fetchRefs": sorted(refs),
        "mapped": mapped, "unmapped": unmapped, "ambiguous": ambiguous,
        "counts": {"seenKeys": len(keys), "mapped": len(mapped), "unmapped": len(unmapped), "ambiguous": len(ambiguous)},
        "livePersistence": False, "expiryInput": False, "approvalEvidence": False,
    }


def _find_total(body: Any) -> tuple[int | None, str | None]:
    for path in TOTAL_PATHS:
        node = body
        for part in path:
            node = node.get(part) if isinstance(node, dict) else None
        if isinstance(node, int) and not isinstance(node, bool) and node >= 0:
            return node, "/".join(path)
    return None, None


def classify_sample(provider: str, sample: dict[str, Any] | None, started_at: str, finished_at: str) -> dict[str, Any]:
    """What completeness evidence a SUPPLIED Workable/Recruitee export can provide. Unknown unless a total is found."""
    p = str(provider or "").strip().lower()
    if p not in UNSAMPLED_PROVIDERS:
        raise BoardIdentityError("unknown_provider", f"{provider!r} is not an unsampled provider")
    base = {"contractVersion": CONTRACT_VERSION, "mode": "dry_run", "provider": p,
            "livePersistence": False, "expiryInput": False, "approvalEvidence": False}
    if sample is None:
        return {**base, "classification": "unknown", "signal": None, "detail": f"no supplied sample for {p}",
                "seenSetComplete": False, "evidence": None}
    if str(sample.get("provider") or "").lower() != p:
        raise BoardIdentityError("provider_mismatch", f"sample is for {sample.get('provider')!r}, not {p}")
    token = sample["board"]["token"]
    canonical_source_id(p, token)
    if ofe._iso("finishedAt", finished_at) < ofe._iso("startedAt", started_at):
        raise ValueError("finishedAt is before startedAt")

    pages, keys, reported_total, signal = [], [], None, None
    for raw in sorted(sample["pages"], key=lambda x: x["index"]):
        status, items, body = ofe._page_status(raw), [], raw.get("body")
        if status == "ok":
            items = next((body[k] for k in SAMPLE_LIST_KEYS[p] if isinstance(body, dict) and isinstance(body.get(k), list)), None)
            if items is None:
                status, items = "error", []
        if status == "ok" and raw["index"] == 0:
            reported_total, signal = _find_total(body)
        keys += [f"{token}:{i[SAMPLE_ID_KEYS[p]]}" for i in items if isinstance(i, dict) and i.get(SAMPLE_ID_KEYS[p])]
        pages.append({"index": raw["index"], "status": status, "httpStatus": raw.get("httpStatus"), "jobsReturned": len(items)})
    completeness = ofe.evaluate_board_completeness(pages, reported_total, len(keys), bool(sample.get("capped")))
    payload = {
        "version": ofe.FETCH_EVIDENCE_VERSION, "source": p, "board": token, "pipeline": "python",
        "schemaMappingVersion": ofe.PY_INGEST_MAPPING_VERSION, "startedAt": started_at, "finishedAt": finished_at,
        "pages": pages, "reportedTotal": reported_total, "mappedJobs": len(keys), "completeness": completeness,
    }
    fetch_ref = "pyfe:" + hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()[:16]
    classification = "sample_shows_provider_total" if reported_total is not None else "unknown"
    proven = completeness["reason"] == ofe.PROVIDER_PROVEN_REASON and len(set(keys)) == len(keys)
    return {**base, "classification": classification, "signal": signal,
            "detail": f"{p} sample: total at {signal}" if signal else f"{p} sample carries no detectable total",
            "seenSetComplete": proven,
            "evidence": {"payload": payload, "provisional": {
                "fetchRef": fetch_ref, "contractVersion": CONTRACT_VERSION, "evidenceClass": classification,
                "boardUrl": sample["board"].get("boardUrl"), "sourceRow": sample["board"].get("sourceRow"), "reasonDetail": []}}}


def _write(out_dir: Path, name: str, doc: dict[str, Any]) -> dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / name).write_bytes((json.dumps(doc, sort_keys=True, indent=2) + "\n").encode("utf-8"))
    return doc


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) evidence-to-jobs join and provider sample classifier.")
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("resolve")
    r.add_argument("--source", required=True)
    r.add_argument("--board", required=True)
    m = sub.add_parser("map")
    for flag in ("--evidence", "--seen", "--jobs", "--out-dir"):
        m.add_argument(flag, required=True, type=Path)
    m.add_argument("--source", required=True)
    m.add_argument("--board", required=True)
    c = sub.add_parser("classify")
    c.add_argument("--provider", required=True)
    c.add_argument("--sample", type=Path)
    c.add_argument("--started-at", required=True)
    c.add_argument("--finished-at", required=True)
    c.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    if a.cmd == "resolve":
        out = {"canonicalSourceId": canonical_source_id(a.source, a.board)}
    elif a.cmd == "map":
        jobs = json.loads(a.jobs.read_text(encoding="utf-8"))
        out = _write(a.out_dir, "job_key_map.json",
                     map_job_keys(_read_jsonl(a.evidence), _read_jsonl(a.seen), jobs, a.source, a.board))["counts"]
    else:
        sample = json.loads(a.sample.read_text(encoding="utf-8")) if a.sample else None
        doc = classify_sample(a.provider, sample, a.started_at, a.finished_at)
        out = {k: _write(a.out_dir, f"provider_classification_{doc['provider']}.json", doc)[k] for k in ("classification", "seenSetComplete")}
    print(json.dumps(out, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
