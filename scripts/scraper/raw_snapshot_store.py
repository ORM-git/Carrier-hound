"""Offline companion to the row 25 raw snapshot store (#910, public.raw_source_snapshots, migration 20261130a).

#910 already owns the store: exact bytes, sha256/length CHECKs, (source_key, external_job_id, sha256) idempotency,
an update-refusing trigger, a 1 MiB cap and a TTL purge. This module adds the offline pieces #910 does not have,
over an export in #910's exact row shape (payload as base64):
  - catalog: rows checked against #910's invariants, deduped, conflicts named; no update/overwrite/delete path
  - source identity join to #933/#945 (provider, token, board URL, source row, evidence hash) and provenance links
    to #944 discovery and #945 registry dry-run records
  - replay: the stored bytes through the real fetchers (request_with_backoff patched, never the network) under a
    caller-supplied clock and mapping label, recording the parser code actually run
  - per-source bounds (OVER_LIMIT, never eviction), a DRY_RUN_ONLY retention-class plan, re-hash verification
It is offline and unwired: no database, no fetch, no deletion. Status OFFLINE_ONLY is not live storage, ingestion
or approval evidence.

  python -m scripts.scraper.raw_snapshot_store build --export export.json --config config.json --clock 2026-12-03T00:00:00Z \
      [--registry-plan DRY_RUN_ONLY.plan.json] [--discovery discovery_report.json] \
      [--replay <sha256>[@<source_key>]=<mapping_version> ...] --out-dir out/
  python -m scripts.scraper.raw_snapshot_store verify --export export.json
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import MappingProxyType
from typing import Any
from unittest.mock import patch

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))
from scripts.scraper import fetchers
from scripts.scraper.raw_snapshots import HARD_MAX_BYTES, sanitize_source_url

CONTRACT_VERSION = "raw-snapshot-store-offline-v1"
EXPORT_CONTRACT = "raw-source-snapshot-export-v1"   # rows of public.raw_source_snapshots (20261130a)
CONFIG_CONTRACT = "raw-snapshot-store-config-v1"
REGISTRY_PLAN_CONTRACT = "registry-dry-run-v1"      # #945
DISCOVERY_CONTRACT = "career-page-discovery-v1"     # #944
ROW_FIELDS = ("id", "source_key", "external_job_id", "ingestion_run_id", "source_url", "content_type", "fetched_at",
              "mapping_version", "payload_sha256", "payload_bytes", "payload_b64", "retention_expires_at", "created_at")
OFFLINE, DRY_RUN = "OFFLINE_ONLY", "DRY_RUN_ONLY"
REPLAY_PARSERS = {"greenhouse": "fetch_greenhouse", "lever": "fetch_lever", "ashby": "fetch_ashby"}  # one GET each
_HEX64 = re.compile(r"^[0-9a-f]{64}$")
REPO = Path(__file__).resolve().parent.parent.parent
FORBIDDEN_OUT = (REPO / "data", REPO / ".github", REPO / "supabase")
OUTPUT_FILES = {"manifest": "OFFLINE_ONLY.snapshot_manifest.json", "stats": "OFFLINE_ONLY.store_stats.json",
                "retention": "DRY_RUN_ONLY.retention_plan.json", "replays": "OFFLINE_ONLY.replay_runs.json",
                "summary": "OFFLINE_ONLY.summary.md"}


class SnapshotStoreError(ValueError):
    pass


def _sha(obj: Any) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _when(v: Any) -> datetime | None:
    try:
        d = datetime.fromisoformat(str(v).strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def identity(row: dict) -> tuple[str, str, str]:
    """#910's unique index: (source_key, coalesce(external_job_id, ''), payload_sha256)."""
    return (row["source_key"], row.get("external_job_id") or "", row["payload_sha256"])


# ---- row checks (#910 invariants, re-checked offline) --------------------------------------------------------

def row_problems(row: Any) -> list[str]:
    if not isinstance(row, dict) or set(row) != set(ROW_FIELDS):
        return [f"row must have exactly {ROW_FIELDS}"]
    p = []
    try:
        payload = base64.b64decode(row["payload_b64"], validate=True)
    except (ValueError, TypeError):
        return ["payload_b64 is not base64"]
    if not 1 <= len(payload) <= HARD_MAX_BYTES:
        p.append(f"payload size {len(payload)} outside 1..{HARD_MAX_BYTES}")
    if not isinstance(row["payload_sha256"], str) or not _HEX64.match(row["payload_sha256"]):
        p.append("payload_sha256 malformed")
    elif hashlib.sha256(payload).hexdigest() != row["payload_sha256"]:
        p.append("payload_sha256 does not match payload bytes")
    if row["payload_bytes"] != len(payload):
        p.append("payload_bytes does not match payload length")
    if not isinstance(row["source_key"], str) or not 1 <= len(row["source_key"]) <= 200:
        p.append("source_key missing")
    if sanitize_source_url(row["source_url"] or "") != row["source_url"]:
        p.append("source_url is not in #910's sanitized form")
    fa, exp = _when(row["fetched_at"]), _when(row["retention_expires_at"])
    if fa is None or exp is None or not (fa < exp and (exp - fa).days <= 180):
        p.append("retention_expires_at must be within (fetched_at, fetched_at + 180 days]")
    if not isinstance(row["mapping_version"], str) or not 1 <= len(row["mapping_version"]) <= 64:
        p.append("mapping_version missing")
    return p


# ---- catalog ---------------------------------------------------------------------------------------------------

class Catalog:
    """Append-only: add() is the only mutator; there is no update, overwrite or delete method."""

    def __init__(self, config: dict):
        self._rows: dict[tuple, MappingProxyType] = {}
        self._config = config
        self.dedupe_hits = 0
        self.conflicts: list[dict] = []
        self.rejected: list[dict] = []
        self.over_limit: list[dict] = []

    def add(self, row: dict) -> str:
        """written | duplicate | conflict | invalid | OVER_LIMIT."""
        problems = row_problems(row)
        if problems:
            self.rejected.append({"id": row.get("id") if isinstance(row, dict) else None, "problems": problems})
            return "invalid"
        key = identity(row)
        old = self._rows.get(key)
        if old is not None:
            if dict(old) == row:
                self.dedupe_hits += 1
                return "duplicate"
            self.conflicts.append({"identity": list(key), "existing": dict(old), "incoming": dict(row),
                                   "differs": sorted(f for f in ROW_FIELDS if old[f] != row[f])})
            return "conflict"
        src = row["source_key"]
        lim = self._config["limits"]
        mine = [r for r in self._rows.values() if r["source_key"] == src]
        for name, value, cap in (("max_snapshots_per_source", len(mine) + 1, lim["max_snapshots_per_source"]),
                                 ("max_bytes_per_source", sum(r["payload_bytes"] for r in mine) + row["payload_bytes"],
                                  lim["max_bytes_per_source"])):
            if value > cap:
                self.over_limit.append({"status": "OVER_LIMIT", "source_key": src, "limit": name, "cap": cap,
                                        "value": value, "rejected_row_id": row["id"]})
                return "OVER_LIMIT"
        self._rows[key] = MappingProxyType(dict(row))
        return "written"

    def rows(self) -> tuple[MappingProxyType, ...]:
        return tuple(self._rows[k] for k in sorted(self._rows))

    def payload(self, row: MappingProxyType) -> bytes:
        return base64.b64decode(row["payload_b64"])


def check_config(c: Any) -> dict:
    if not isinstance(c, dict) or c.get("contract_version") != CONFIG_CONTRACT:
        raise SnapshotStoreError(f"config must be {CONFIG_CONTRACT}")
    lim = c.get("limits") or {}
    for f in ("max_snapshots_per_source", "max_bytes_per_source"):
        if type(lim.get(f)) is not int or lim[f] < 1:
            raise SnapshotStoreError(f"limits.{f} must be a positive integer")
    classes = c.get("retention_classes") or {}
    if not classes or not all(isinstance(v, dict) and v.get("kind") in ("evidence_keep", "rolling_n") for v in classes.values()):
        raise SnapshotStoreError("retention_classes must map names to {kind: evidence_keep|rolling_n}")
    for name, v in classes.items():
        if v["kind"] == "rolling_n" and (type(v.get("n")) is not int or v["n"] < 1):
            raise SnapshotStoreError(f"retention class {name} needs n >= 1")
    rules = c.get("assign")
    if not isinstance(rules, list) or not rules or rules[-1].get("when") != "default" \
            or not all(r.get("class") in classes for r in rules):
        raise SnapshotStoreError("assign must be a list of rules ending in {when: default}, each naming a retention class")
    return c


# ---- identity and provenance joins ----------------------------------------------------------------------------

def joins(rows: tuple, plan: Any, discovery: Any) -> dict[str, dict]:
    """Per row id: source identity from source_key/source_url plus #945 (#933) and #944 provenance when supplied."""
    if plan is not None and (not isinstance(plan, dict) or plan.get("contract_version") != REGISTRY_PLAN_CONTRACT):
        raise SnapshotStoreError(f"registry plan must be {REGISTRY_PLAN_CONTRACT}")
    if discovery is not None and (not isinstance(discovery, dict) or discovery.get("contract_version") != DISCOVERY_CONTRACT):
        raise SnapshotStoreError(f"discovery must be {DISCOVERY_CONTRACT}")
    cands = {c["key"]: c for c in (plan or {}).get("candidates") or [] if c.get("kind") == "verified_board_proposal" and c.get("key")}
    disc: dict[str, list[dict]] = {}
    for r in (discovery or {}).get("records") or []:
        for a in r.get("ats_candidates") or []:
            disc.setdefault(str(a.get("destination")).casefold(), []).append(r)
    out = {}
    for row in rows:
        provider, _, token = row["source_key"].partition(":")
        c = cands.get(row["source_key"].casefold())
        n = (c or {}).get("normalized") or {}
        d = disc.get(row["source_key"].casefold(), [])
        out[row["id"]] = {
            "provider": provider or None, "token": token or None,
            "board_url": n.get("board_url"),  # #933/#945 public board URL; the fetched API URL stays in source_url
            "source_url": row["source_url"],
            "source_row": n.get("source_row"), "evidence_hash": n.get("evidence_hash"),
            "registry_action": (c or {}).get("action"),
            "provenance": {
                "registry_dry_run_record_id": f"{REGISTRY_PLAN_CONTRACT}:{plan['plan_fingerprint']}:{c['key']}" if c else None,
                "discovery_record_ids": sorted(f"{DISCOVERY_CONTRACT}:{x.get('source_version')}:{x.get('source_row')}" for x in d),
            },
            "join_note": None if c else "source not in the supplied #945 registry plan: source_row/evidence_hash unknown",
        }
    return out


# ---- retention plan --------------------------------------------------------------------------------------------

def _klass(row, j, rules) -> str:
    for r in rules:
        w = r["when"]
        if w == "default" or (w == "registry_action_in" and j["registry_action"] in r.get("values", [])) \
                or (w == "source_key_prefix" and row["source_key"].startswith(r.get("value", "\0"))):
            return r["class"]
    raise SnapshotStoreError("no retention rule matched")  # unreachable: config ends with default


def retention_plan(rows: tuple, jn: dict, config: dict, clock: datetime) -> dict:
    classes, rules = config["retention_classes"], config["assign"]
    entries = []
    by_source: dict[tuple, list] = {}
    for row in rows:
        by_source.setdefault((row["source_key"], row["external_job_id"] or ""), []).append(row)
    for (src, job), rs in sorted(by_source.items()):
        rs = sorted(rs, key=lambda r: (_when(r["fetched_at"]), r["id"]), reverse=True)  # newest first
        for i, row in enumerate(rs):
            name = _klass(row, jn[row["id"]], rules)
            kind = classes[name]
            ttl_expired = _when(row["retention_expires_at"]) <= clock
            if kind["kind"] == "evidence_keep":
                action = "keep_but_ttl_conflict" if ttl_expired else "keep"
                reason = ("#910 TTL has passed: its purge would delete an evidence_keep row; owner must extend retention "
                          "before purge" if ttl_expired else "evidence_keep")
            elif i >= kind["n"]:
                action, reason = "would_purge", f"rolling_n: newer than {kind['n']} kept; this is #{i + 1}"
            elif ttl_expired:
                action, reason = "would_purge", "#910 retention_expires_at has passed"
            else:
                action, reason = "keep", f"rolling_n: within newest {kind['n']}"
            entries.append({"id": row["id"], "source_key": src, "external_job_id": row["external_job_id"],
                            "payload_sha256": row["payload_sha256"], "retention_class": name, "action": action,
                            "reason": reason, "retention_expires_at": row["retention_expires_at"]})
    return {"status": DRY_RUN, "contract_version": CONTRACT_VERSION, "clock": clock.isoformat().replace("+00:00", "Z"),
            "deletes_performed": 0, "entries": entries,
            "counts": {a: sum(e["action"] == a for e in entries) for a in ("keep", "would_purge", "keep_but_ttl_conflict")},
            "note": "Simulation only. Nothing is deleted; #910's purge_raw_source_snapshots remains the only delete path."}


# ---- replay ----------------------------------------------------------------------------------------------------

class _StoredResponse:
    """Stands in for the fetcher's HTTP response: the stored bytes, nothing else."""

    def __init__(self, payload: bytes, url: str, content_type: str):
        self._payload, self.url = payload, url
        self.headers = {"content-type": content_type}
        self.status_code = 200

    def json(self) -> Any:
        return json.loads(self._payload.decode("utf-8"))


def _run_without_io(coro: Any) -> Any:
    """Drive a coroutine with no event loop. The stored response needs no I/O, so any real await is an error."""
    try:
        coro.send(None)
    except StopIteration as done:
        return done.value
    coro.close()
    raise SnapshotStoreError("replay parser attempted real async I/O; refused")


def _parser_fingerprint() -> str:
    return hashlib.sha256(Path(fetchers.__file__).read_bytes()).hexdigest()


def replay(catalog: Catalog, key: str, mapping_version: str, clock: str, source_key: str | None = None) -> dict:
    rows = [r for r in catalog.rows() if r["payload_sha256"] == key and (source_key is None or r["source_key"] == source_key)]
    base = {"snapshot_key": key, "source_key": source_key, "requested_mapping_version": mapping_version, "clock": clock}
    if not isinstance(mapping_version, str) or not mapping_version.strip():
        return {**base, "status": "invalid", "reason": "mapping_version is required"}
    if len(rows) != 1:
        return {**base, "status": "invalid", "reason": "no such snapshot" if not rows else "key is ambiguous; pass @source_key"}
    row = rows[0]
    provider, _, token = row["source_key"].partition(":")
    fn_name = REPLAY_PARSERS.get(provider)
    base.update(source_key=row["source_key"], snapshot_id=row["id"], captured_mapping_version=row["mapping_version"],
                remapped=mapping_version != row["mapping_version"])
    if fn_name is None:
        return {**base, "status": "unsupported_parser", "reason": f"no single-request replay parser for {provider!r}"}
    payload = catalog.payload(row)
    if hashlib.sha256(payload).hexdigest() != key:
        return {**base, "status": "invalid", "reason": "stored payload does not hash to its key"}
    calls: list[str] = []

    async def stored(_client, _limiter, method, url, **_kw):
        calls.append(f"{method} {url}")
        return _StoredResponse(payload, url, row["content_type"])

    fn = getattr(fetchers, fn_name)
    with patch.object(fetchers, "request_with_backoff", stored), patch.object(fetchers, "_iso_now", lambda: clock):
        jobs = _run_without_io(fn(None, None, {"token": token, "name": token, "slug": token}))
    return {**base, "status": "replayed", "parser": f"scripts.scraper.fetchers.{fn_name}",
            "parser_code_sha256": _parser_fingerprint(), "requests_served_from_snapshot": calls,
            "jobs": len(jobs), "output_sha256": _sha(jobs), "output": jobs}


def verify(export: Any) -> dict:
    """Re-hash every stored payload; any changed byte fails and names the key and row."""
    problems = []
    for row in (export or {}).get("rows") or []:
        try:
            payload = base64.b64decode(row.get("payload_b64") or "", validate=True)
        except (ValueError, TypeError):
            problems.append({"payload_sha256": row.get("payload_sha256"), "id": row.get("id"), "problem": "payload_b64 unreadable"})
            continue
        if hashlib.sha256(payload).hexdigest() != row.get("payload_sha256") or len(payload) != row.get("payload_bytes"):
            problems.append({"payload_sha256": row.get("payload_sha256"), "id": row.get("id"),
                             "problem": "stored payload does not match its key"})
    return {"status": OFFLINE, "verified": not problems, "rows": len((export or {}).get("rows") or []), "problems": problems}


# ---- build ----------------------------------------------------------------------------------------------------

def build(export: Any, config: Any, clock: str, plan: Any = None, discovery: Any = None,
          replays: list[tuple[str, str | None, str]] = ()) -> dict:
    config = check_config(config)
    now = _when(clock)
    if now is None:
        raise SnapshotStoreError("clock must be a caller-supplied ISO timestamp")
    if not isinstance(export, dict) or export.get("contract_version") != EXPORT_CONTRACT or not isinstance(export.get("rows"), list):
        raise SnapshotStoreError(f"export must be {EXPORT_CONTRACT} with a rows list")
    cat = Catalog(config)
    writes = [{"id": r.get("id") if isinstance(r, dict) else None, "result": cat.add(r)} for r in export["rows"]]
    rows = cat.rows()
    jn = joins(rows, plan, discovery)
    runs = [replay(cat, k, mv, clock, sk) for k, sk, mv in replays]
    content: dict[str, list] = {}
    for r in rows:
        content.setdefault(r["payload_sha256"], []).append(r["id"])
    records = [{"key": r["payload_sha256"], "id": r["id"], "identity_910": list(identity(r)),
                "source_identity": {k: jn[r["id"]][k] for k in ("provider", "token", "board_url", "source_url", "source_row", "evidence_hash")},
                "registry_action": jn[r["id"]]["registry_action"], "provenance": jn[r["id"]]["provenance"],
                "join_note": jn[r["id"]]["join_note"], "fetched_at": r["fetched_at"], "content_type": r["content_type"],
                "byte_size": r["payload_bytes"], "mapping_version_at_write": r["mapping_version"],
                "retention_expires_at": r["retention_expires_at"], "external_job_id": r["external_job_id"],
                "ingestion_run_id": r["ingestion_run_id"]} for r in rows]
    plan_out = retention_plan(rows, jn, config, now)
    cls = {e["id"]: e["retention_class"] for e in plan_out["entries"]}
    for rec in records:
        rec["retention_class"] = cls[rec["id"]]
    per_source: dict[str, dict] = {}
    for r in rows:
        s = per_source.setdefault(r["source_key"], {"snapshots": 0, "bytes": 0, "status": "ok"})
        s["snapshots"] += 1
        s["bytes"] += r["payload_bytes"]
    for o in cat.over_limit:
        per_source.setdefault(o["source_key"], {"snapshots": 0, "bytes": 0})["status"] = "OVER_LIMIT"
    status = OFFLINE
    manifest = {"status": status, "contract_version": CONTRACT_VERSION, "store": "public.raw_source_snapshots (#910, migration 20261130a)",
                "export_contract": EXPORT_CONTRACT, "clock": clock, "records": records, "writes": writes,
                "conflicts": cat.conflicts, "rejected": cat.rejected, "over_limit": cat.over_limit,
                "claims": {"live_storage": False, "ingestion": False, "approval": False, "deletes_performed": 0}}
    stats = {"status": status, "contract_version": CONTRACT_VERSION, "rows_accepted": len(rows),
             "per_source": dict(sorted(per_source.items())),
             "dedupe_hits": cat.dedupe_hits, "content_dedupe_hits": sum(len(v) - 1 for v in content.values()),
             "distinct_payloads": len(content), "bytes_total": sum(r["payload_bytes"] for r in rows),
             "conflicts": len(cat.conflicts), "rejected": len(cat.rejected), "over_limit": len(cat.over_limit),
             "replay_runs": len(runs), "replays_ok": sum(r["status"] == "replayed" for r in runs)}
    return {"manifest": manifest, "stats": stats, "retention": plan_out,
            "replays": {"status": status, "contract_version": CONTRACT_VERSION, "runs": runs}}


def render_summary(r: dict) -> str:
    s, m, ret = r["stats"], r["manifest"], r["retention"]
    lines = [f"# Raw snapshot store (offline companion to #910): {m['status']}", "",
             "Not live storage, ingestion or approval. Nothing was fetched or deleted.", "",
             f"- rows accepted: {s['rows_accepted']} ({s['distinct_payloads']} distinct payloads, {s['bytes_total']} bytes)",
             f"- dedupe hits: {s['dedupe_hits']}; content dedupe hits: {s['content_dedupe_hits']}",
             f"- conflicts: {s['conflicts']}; rejected: {s['rejected']}; over limit: {s['over_limit']}",
             f"- replays: {s['replays_ok']}/{s['replay_runs']} replayed",
             f"- retention (DRY_RUN_ONLY): {ret['counts']}", "", "## Per source"]
    lines += [f"- {k}: {v['snapshots']} snapshots, {v['bytes']} bytes, {v['status']}" for k, v in s["per_source"].items()]
    for c in m["conflicts"]:
        lines.append(f"- CONFLICT {c['identity'][0]}: rows {c['existing']['id']} vs {c['incoming']['id']} differ in {c['differs']}")
    for o in m["over_limit"]:
        lines.append(f"- OVER_LIMIT {o['source_key']}: {o['limit']} {o['value']} > {o['cap']} (row {o['rejected_row_id']} not accepted)")
    return "\n".join(lines) + "\n"


def write_outputs(result: dict, out_dir: Path) -> list[Path]:
    target = Path(out_dir).resolve()
    for bad in FORBIDDEN_OUT:
        if target == bad.resolve() or bad.resolve() in target.parents:
            raise SnapshotStoreError(f"refusing to write into {bad}")
    target.mkdir(parents=True, exist_ok=True)
    paths = []
    for key, name in OUTPUT_FILES.items():
        text = render_summary(result) if key == "summary" else json.dumps(result[key], indent=2, ensure_ascii=False) + "\n"
        p = target / name
        p.write_text(text, encoding="utf-8", newline="\n")
        paths.append(p)
    return paths


def _replay_arg(s: str) -> tuple[str, str | None, str]:
    left, _, mv = s.partition("=")
    key, _, src = left.partition("@")
    return key, src or None, mv


def _load(p: Path | None) -> Any:
    return json.loads(p.read_text(encoding="utf-8")) if p else None


def main(argv: list[str] | None = None) -> int:
    a = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = a.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--export", required=True, type=Path)
    b.add_argument("--config", required=True, type=Path)
    b.add_argument("--clock", required=True)
    b.add_argument("--registry-plan", type=Path)
    b.add_argument("--discovery", type=Path)
    b.add_argument("--replay", action="append", default=[])
    b.add_argument("--out-dir", required=True, type=Path)
    v = sub.add_parser("verify")
    v.add_argument("--export", required=True, type=Path)
    args = a.parse_args(argv)
    try:
        if args.cmd == "verify":
            r = verify(_load(args.export))
            print(json.dumps(r))
            return 0 if r["verified"] else 1
        result = build(_load(args.export), _load(args.config), args.clock, _load(args.registry_plan), _load(args.discovery),
                       [_replay_arg(s) for s in args.replay])
        write_outputs(result, args.out_dir)
    except (SnapshotStoreError, OSError, json.JSONDecodeError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(json.dumps({k: result["stats"][k] for k in ("rows_accepted", "dedupe_hits", "conflicts", "over_limit", "replay_runs")}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
