"""Row 25 offline half (the gaps only), DRY RUN ONLY: a source-snapshot contract with a declared mapping-version
registry, snapshot validation, explicit replay labeling, per-kind retention flags and a schema drift report.

Scope, agreed with the owner: #910 (merged) already owns the store (public.raw_source_snapshots, migration 20261130a,
NOT APPLIED: exact bytes, hash and length CHECKs, idempotency key, update-refusing trigger, 1 MiB cap, TTL purge) and
open Draft #951 owns replay through the real fetchers, the retention-class plan and re-hash verification. This module
does not duplicate them. It adds:
  - a mapping-version registry: a snapshot or replay naming an undeclared version is rejected, never accepted
  - contract validation of snapshots in #910's row shape, with every contract field's provenance named
  - immutability labels across a snapshot set: identical rows are duplicates; a changed payload for the same slot is a
    new snapshot with a new hash (newSnapshotOf), never an edit
  - replay labeling: a small declarative normalizer per registry version; the same snapshot plus the same version gives
    the same normalized output and hash; a different version is labeled different_version, never silent
  - per-kind retention flags from a policy fixture (expired_for_retention with the rule named); nothing is removed
  - schema_drift: contract fields against the columns declared in 20261130a (raw_source_snapshots) and 20261116b /
    schema.generated.sql (internal_ingestion.job_source_records), both sides named. DB object existence is unverified.

Owner-gated and NOT claimed here: choosing storage, creating DB objects, connecting snapshot writes to ingestion, and
checking any real store. No apply path, network, database client or caller in any run path.

  python -m scripts.scraper.source_snapshot_contract --snapshots S.json --registry R.json --retention P.json \
      --now 2026-12-01T00:00:00Z [--replay-version py-ingest-map-v2] --out-dir out/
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

CONTRACT_VERSION = "source-snapshot-dry-run-v1"
STATUS = "DRY_RUN_ONLY"
EVIDENCE_BASIS = "fixture-derived; not production evidence"
SNAPSHOTS_CONTRACT = "source-snapshot-set-v1"
REGISTRY_CONTRACT = "mapping-version-registry-v1"
RETENTION_CONTRACT = "snapshot-retention-policy-v1"
REPO_ROOT = Path(__file__).resolve().parent.parent.parent
DB_OBJECTS_LINE = "DB object existence: unverified (no database is read)"
KINDS = ("listing", "detail")
MAX_RETENTION_DAYS = 180  # #910's retention window CHECK
HARD_MAX_BYTES = 1_048_576  # #910's payload_bytes CHECK
ONE_DAY = ofe._iso("a", "2000-01-02T00:00:00Z") - ofe._iso("b", "2000-01-01T00:00:00Z")  # a timedelta without importing datetime
NEGATIVE_CONTROL = {"snapshotStored": False, "dbWrite": False, "liveFetch": False, "storageChosen": False,
                    "applied": False, "productionEvidence": False}
TABLES = {"public.raw_source_snapshots": "supabase/migrations/20261130a_raw_source_snapshots.sql",
          "internal_ingestion.job_source_records": "supabase/migrations/20261116b_ten_million_system_design_schema.sql"}
RSS, JSR = TABLES
# contract field -> (provenance, {table: column or None})
CONTRACT_FIELDS = {
    "source_key":       ("lowercased '<provider>:<token>' (#971 identity rule)", {RSS: "source_key", JSR: "source_id"}),
    "provider":         ("source_key prefix: provider name", {RSS: "source_key", JSR: None}),
    "board_token":      ("source_key suffix: bare board token", {RSS: "source_key", JSR: None}),
    "source_job_id":    ("provider job id; null for a listing payload", {RSS: "external_job_id", JSR: "external_job_id"}),
    "fetched_at":       ("fetch finish time from the fetch run", {RSS: "fetched_at", JSR: "fetched_at"}),
    "fetch_run_id":     ("ingestion run that made the fetch", {RSS: "ingestion_run_id", JSR: "ingestion_batch_id"}),
    "payload_kind":     ("listing or detail, from the request made", {RSS: None, JSR: None}),
    "mapping_version":  ("normalizer version declared in the registry", {RSS: "mapping_version", JSR: None}),
    "content_hash":     ("sha256 of the exact payload bytes", {RSS: "payload_sha256", JSR: None}),
    "payload_bytes":    ("byte length of the exact payload", {RSS: "payload_bytes", JSR: None}),
    "payload":          ("exact response bytes (a fixture file reference here)", {RSS: "payload", JSR: "raw_payload"}),
    "content_type":     ("response Content-Type", {RSS: "content_type", JSR: None}),
    "source_url":       ("sanitized request URL", {RSS: "source_url", JSR: None}),
    "retention_expires_at": ("fetched_at + the policy days for its kind", {RSS: "retention_expires_at", JSR: None}),
}
TYPE_NOTES = {(JSR, "source_id"): "uuid foreign key, not a '<provider>:<token>' text key",
              (JSR, "raw_payload"): "jsonb, not exact bytes: a re-serialized payload cannot be re-hashed"}
SNAPSHOT_FIELDS = ("source_key", "external_job_id", "ingestion_run_id", "source_url", "content_type", "fetched_at",
                   "mapping_version", "payload_sha256", "payload_bytes", "payload_kind", "payload_ref")


def _check(doc: Any, name: str, contract: str, status: str | None = None) -> dict[str, Any]:
    if not isinstance(doc, dict) or doc.get("contractVersion") != contract:
        raise ValueError(f"{name}: contractVersion must be {contract!r}")
    if status and doc.get("status") != status:
        raise ValueError(f"{name}: status must be {status!r}")
    return doc


def _repo_file(rel: Any) -> Path:
    p = Path(str(rel or ""))
    if not rel or p.is_absolute() or ".." in p.parts or not (REPO_ROOT / p).is_file():
        raise ValueError(f"file must be an existing repo-relative path: {rel!r}")
    return REPO_ROOT / p


def check_registry(reg: Any) -> dict[str, Any]:
    _check(reg, "registry", REGISTRY_CONTRACT)
    versions = reg.get("versions")
    if not isinstance(versions, dict) or not versions:
        raise ValueError("registry: versions must be a non-empty object")
    for v, e in versions.items():
        n = (e or {}).get("normalizer") or {}
        if not str((e or {}).get("description") or "").strip() or n.get("kind") not in ("json_list", "html_title"):
            raise ValueError(f"registry: {v} needs a description and a normalizer of kind json_list or html_title")
        if n["kind"] == "json_list" and not (isinstance(n.get("listPaths"), dict) and isinstance(n.get("fields"), list) and n.get("idField")):
            raise ValueError(f"registry: {v} json_list needs listPaths, idField and fields")
    return reg


def check_retention(pol: Any) -> dict[str, Any]:
    _check(pol, "retention", RETENTION_CONTRACT, "PROPOSAL")
    for k in KINDS:
        d = (pol.get("kinds") or {}).get(k, {}).get("days")
        if not isinstance(d, int) or isinstance(d, bool) or not 1 <= d <= MAX_RETENTION_DAYS:
            raise ValueError(f"retention: kinds.{k}.days must be an integer in 1..{MAX_RETENTION_DAYS} (#910 window)")
    return pol


def normalize(payload: bytes, provider: str, version: str, registry: dict[str, Any]) -> list[Any]:
    """Declarative replay: the same bytes and the same declared version always give the same output."""
    if version not in registry["versions"]:
        raise ValueError(f"replay version {version!r} is not declared in the registry")
    n = registry["versions"][version]["normalizer"]
    text = payload.decode("utf-8")
    if n["kind"] == "html_title":
        lo, hi = text.lower().find("<title>"), text.lower().find("</title>")
        return [text[lo + 7:hi].strip()] if 0 <= lo < hi else []
    node: Any = json.loads(text)
    path = n["listPaths"].get(provider)
    if path is None:
        return []
    for part in ([] if path == "$" else path.split(".")):
        node = node.get(part) if isinstance(node, dict) else None
    items = node if isinstance(node, list) else []
    return sorted(([i.get(f) for f in n["fields"]] for i in items if isinstance(i, dict) and i.get(n["idField"]) is not None),
                  key=lambda row: json.dumps(row, sort_keys=True))


def validate(snapshots: list[dict[str, Any]], registry: dict[str, Any], policy: dict[str, Any], now_dt,
             replay_version: str | None) -> list[dict[str, Any]]:
    out, seen_full, seen_slot = [], {}, {}
    for i, s in enumerate(snapshots):
        ref = f"snapshots[{i}]"
        problems = [f"missing {f}" for f in SNAPSHOT_FIELDS if f not in s]
        rec: dict[str, Any] = {"ref": ref, "snapshotId": s.get("snapshotId") or ref}
        payload = b""
        if not problems:
            key = str(s["source_key"])
            provider, sep, token = key.partition(":")
            if not sep or key != key.lower() or not token or any(c in token for c in ":/ \t"):
                problems.append("source_key must be lowercased '<provider>:<bare token>'")
            if s["payload_kind"] not in KINDS:
                problems.append(f"payload_kind must be one of {KINDS}")
            if s["mapping_version"] not in registry["versions"]:  # rule: declared mapping version
                problems.append(f"undeclared_mapping_version: {s['mapping_version']}")
            try:
                payload = _repo_file(s["payload_ref"]).read_bytes()
            except ValueError as exc:
                problems.append(str(exc))
            if payload:
                if hashlib.sha256(payload).hexdigest() != s["payload_sha256"]:
                    problems.append("hash_mismatch: payload_sha256 is not the sha256 of the payload bytes")
                if len(payload) != s["payload_bytes"] or not 1 <= len(payload) <= HARD_MAX_BYTES:
                    problems.append("payload_bytes does not equal the payload length (or is outside 1..1 MiB)")
            rec.update({"provider": provider, "boardToken": token, "providerCaveat": _caveat(provider)})
        if problems:
            out.append({**rec, "verdict": "rejected", "problems": problems})
            continue
        fetched = ofe._iso("fetched_at", s["fetched_at"])
        days = policy["kinds"][s["payload_kind"]]["days"]
        expires = fetched + days * ONE_DAY
        rec.update({"verdict": "valid", "contentHash": s["payload_sha256"], "mappingVersion": s["mapping_version"],
                    "payloadKind": s["payload_kind"], "fetchedAt": s["fetched_at"],
                    "retention": {"rule": f"{s['payload_kind']}: {days} days", "expiresAt": expires.isoformat(),
                                  "status": "expired_for_retention" if now_dt >= expires else "within_retention",
                                  "action": "flag only; nothing is removed"}})
        full = (s["source_key"], s["external_job_id"], s["payload_sha256"])
        slot = (s["source_key"], s["external_job_id"], s["payload_kind"], s["source_url"])
        if full in seen_full:
            prior = seen_full[full]
            meta_same = all(snapshots[prior][f] == s[f] for f in ("mapping_version", "content_type", "payload_kind"))
            rec["immutability"] = {"label": "duplicate_of" if meta_same else "metadata_conflict", "of": out[prior]["snapshotId"]}
        elif slot in seen_slot:
            rec["immutability"] = {"label": "newSnapshotOf", "of": out[seen_slot[slot]]["snapshotId"],
                                   "note": "payload changed for the same slot: a new snapshot with a new hash, never an edit"}
        else:
            rec["immutability"] = {"label": "first_in_slot"}
        seen_full.setdefault(full, i)
        seen_slot[slot] = i
        version = replay_version or s["mapping_version"]
        try:
            output, error = normalize(payload, rec["provider"], version, registry), None
        except (UnicodeDecodeError, json.JSONDecodeError):
            output, error = None, f"{version} cannot read this payload (normalizer kind does not match the payload)"
        rec["replay"] = {"snapshotMappingVersion": s["mapping_version"], "replayMappingVersion": version,
                         "versionLabel": "same_version" if version == s["mapping_version"] else
                         f"different_version: {s['mapping_version']} -> {version}",
                         "normalizedOutput": output, "replayError": error,
                         "outputHash": None if output is None else hashlib.sha256(json.dumps(output, sort_keys=True).encode()).hexdigest()}
        out.append(rec)
    return out


def _caveat(provider: str) -> str:
    spec = ofe.PROVIDERS.get(provider) or {}
    if spec.get("single_response"):
        return "single_response_source: completeness unverifiable"
    if spec.get("unsampled") or not spec:
        return "unsampled: unknown until supplied exports exist"
    return "provider_proven_total"


def _split_top(s: str) -> list[str]:
    out, depth, cur = [], 0, []
    for ch in s:
        depth += (ch == "(") - (ch == ")")
        if ch == "," and depth == 0:
            out.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
    return out + ["".join(cur)]


def table_columns(sql: str, table: str) -> dict[str, str]:
    lines = [ln.split("--", 1)[0] for ln in sql.splitlines()]
    text = "\n".join(lines)
    head = f"create table if not exists {table} ("
    at = text.lower().find(head)
    if at < 0:
        raise ValueError(f"{table} is not declared in the given file")
    body, depth, i = [], 1, at + len(head)
    while depth and i < len(text):
        depth += (text[i] == "(") - (text[i] == ")")
        if depth:
            body.append(text[i])
        i += 1
    cols = {}
    for item in _split_top("".join(body)):
        words = item.split()
        if words and words[0].lower() not in ("constraint", "primary", "unique", "check", "foreign", "exclude"):
            cols[words[0].lower()] = words[1].lower() if len(words) > 1 else ""
    return cols


def drift(paths: dict[str, str] | None = None) -> dict[str, Any]:
    paths = paths or TABLES
    report = {}
    for table, rel in paths.items():
        cols = table_columns(_repo_file(rel).read_text(encoding="utf-8"), table)
        items, used = [], set()
        for field, (prov, mapping) in CONTRACT_FIELDS.items():
            col = mapping.get(table)
            if col is None:
                items.append({"kind": "schema_drift", "type": "contract_only", "contractField": field, "column": None,
                              "detail": f"{field} ({prov}) has no column in {table}"})
            elif col not in cols:
                items.append({"kind": "schema_drift", "type": "mapped_column_missing", "contractField": field, "column": col,
                              "detail": f"{field} maps to {table}.{col}, which the file does not declare"})
            else:
                used.add(col)
                if (table, col) in TYPE_NOTES:
                    items.append({"kind": "schema_drift", "type": "type_mismatch", "contractField": field, "column": col,
                                  "detail": f"{table}.{col} is {TYPE_NOTES[(table, col)]}"})
        for col in sorted(set(cols) - used):
            items.append({"kind": "schema_drift", "type": "table_only", "contractField": None, "column": col,
                          "detail": f"{table}.{col} ({cols[col]}) has no contract field"})
        report[table] = {"file": rel, "columns": cols, "drift": items}
    return report


def evaluate(snaps: Any, registry: Any, policy: Any, now: str, replay_version: str | None = None,
             table_paths: dict[str, str] | None = None) -> dict[str, Any]:
    _check(snaps, "snapshots", SNAPSHOTS_CONTRACT)
    check_registry(registry)
    check_retention(policy)
    if replay_version is not None and replay_version not in registry["versions"]:
        raise ValueError(f"replay version {replay_version!r} is not declared in the registry")
    rows = validate(snaps.get("snapshots") or [], registry, policy, ofe._iso("now", now), replay_version)
    return {"contractVersion": CONTRACT_VERSION, "status": STATUS, "mode": "dry_run", "now": now,
            "evidenceBasis": EVIDENCE_BASIS, **NEGATIVE_CONTROL, "dbObjectsLine": DB_OBJECTS_LINE, "dbObjectsVerified": False,
            "contractFields": {f: {"provenance": p, "columns": m} for f, (p, m) in CONTRACT_FIELDS.items()},
            "registryVersions": sorted(registry["versions"]), "replayVersion": replay_version,
            "snapshots": rows,
            "summary": {"valid": sum(r["verdict"] == "valid" for r in rows), "rejected": sum(r["verdict"] == "rejected" for r in rows),
                        "expiredForRetention": [r["snapshotId"] for r in rows if r.get("retention", {}).get("status") == "expired_for_retention"],
                        "immutabilityLabels": {r["snapshotId"]: r["immutability"]["label"] for r in rows if "immutability" in r}},
            "schemaDrift": drift(table_paths),
            "ownerGated": ["choosing storage", "creating DB objects", "connecting snapshot writes to ingestion", "checking a real store"]}


def summarize(b: dict[str, Any]) -> str:
    lines = [f"# Source snapshot contract ({b['status']}, {b['contractVersion']})", "", b["dbObjectsLine"], "",
             f"Clock {b['now']}. All rows are {b['evidenceBasis']}. Registry versions: {', '.join(b['registryVersions'])}.", "",
             "| snapshot | verdict | immutability | retention | replay | problems |", "|---|---|---|---|---|---|"]
    for r in b["snapshots"]:
        lines.append(f"| {r['snapshotId']} | {r['verdict']} | {r.get('immutability', {}).get('label', '-')} | "
                     f"{r.get('retention', {}).get('status', '-')} | {r.get('replay', {}).get('versionLabel', '-')} | "
                     f"{'; '.join(r.get('problems', [])) or '-'} |")
    for t, d in b["schemaDrift"].items():
        lines += ["", f"## schema_drift vs {t} ({len(d['drift'])})", ""] + [f"- {x['type']}: {x['detail']}" for x in d["drift"]]
    lines += ["", "Owner-gated, not claimed here: " + ", ".join(b["ownerGated"]) + "."]
    return "\n".join(lines) + "\n"


def run(paths: dict[str, Path], now: str, replay_version: str | None, out_dir: Path) -> dict[str, Any]:
    """Writes exactly source_snapshot_contract.json and source_snapshot_summary.md into out_dir and nothing else."""
    d = {k: json.loads(Path(p).read_text(encoding="utf-8")) for k, p in paths.items()}
    bundle = evaluate(d["snapshots"], d["registry"], d["retention"], now, replay_version)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "source_snapshot_contract.json").write_bytes((json.dumps(bundle, sort_keys=True, indent=2) + "\n").encode("utf-8"))
    (out_dir / "source_snapshot_summary.md").write_bytes(summarize(bundle).encode("utf-8"))
    return bundle


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) source-snapshot contract checks for row 25.")
    for name in ("snapshots", "registry", "retention"):
        ap.add_argument(f"--{name}", required=True, type=Path)
    ap.add_argument("--now", required=True, help="fixture clock, ISO timestamp")
    ap.add_argument("--replay-version", help="declared mapping version to replay every valid snapshot with")
    ap.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    sys.stdout.write(summarize(run({"snapshots": a.snapshots, "registry": a.registry, "retention": a.retention},
                                   a.now, a.replay_version, a.out_dir)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
