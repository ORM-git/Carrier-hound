"""Row 86 offline half, DRY RUN ONLY: which job fields each provider's payload natively supplies, and a manufacture guard.

Fields: applicantCount, hiddenExpiredFlag, deletionReason, recruiterEasyApply. For each provider and field the result is
  native_supplied    a non-null value sits at a field key in a listed export (the exact payload path is echoed)
  absent_in_payload  exports were scanned and no field key carries a value (never read as zero)
  unknown_unsampled  the provider has no listed export (never read as absent)
Field keys are this module's own list (the first five applicant keys mirror src/lib/jobs/service.ts); no competitor
field or semantics is used.

Export origin decides what a row can claim: only `supplied_export` (a raw export supplied by the owner, copied as
supplied) can establish a provider fact. `repo_test_fixture` (existing hand-made repo fixtures) and
`synthetic_test_export` are evaluated for illustration only (establishesProviderFact false).

Completeness caveat per provider is carried from established facts, never re-derived: Greenhouse and SmartRecruiters
provider_proven_total; Ashby and Lever single_response_source (completeness unverifiable; a single response is never
evidence of completeness); Workable and Recruitee unsampled until supplied exports exist. Board identity: an export's
board is the bare token; sourceKey = lowercased '<provider>:<token>'.

Manufacture guard (--claims): each claimed applicant number, deletion reason, hidden flag or recruiter identity must
trace to an exact payload path in an export listed for that provider, ending at a key for that field, with an equal
value. Anything else is rejected as manufactured, naming the row.

Owner-gated and NOT claimed here: sampling real providers, any jobs-model or DB change, and source completeness
beyond the established facts. No apply path, network or database client, and no caller in any run path.

  python -m scripts.scraper.applicant_provenance_evaluator --sampling sampling.json [--claims claims.json] --out-dir out/
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from scripts.scraper import offline_fetch_evidence as ofe

CONTRACT_VERSION = "applicant-provenance-dry-run-v1"
STATUS = "DRY_RUN_ONLY"
EVIDENCE_BASIS = "fixture-derived; not production evidence"
SAMPLING_CONTRACT = "applicant-provenance-sampling-v1"
CLAIMS_CONTRACT = "applicant-provenance-claims-v1"
REPO_ROOT = Path(__file__).resolve().parent.parent.parent
FIELDS = {
    "applicantCount": ("applicantCount", "applicant_count", "applicantsCount", "applicants_count", "applicants",
                       "numberOfApplicants"),
    "hiddenExpiredFlag": ("hidden", "isHidden", "is_hidden", "expired", "isExpired", "is_expired", "isListed",
                          "is_listed", "active", "is_active", "expiresAt", "expires_at", "closedAt", "closed_at"),
    "deletionReason": ("deletionReason", "deletion_reason", "closedReason", "closed_reason", "closeReason", "closeReasonCode"),
    "recruiterEasyApply": ("recruiter", "recruiterName", "recruiter_name", "hiringManager", "hiring_manager", "easyApply",
                           "easy_apply", "isEasyApply"),
}
ORIGINS = ("supplied_export", "repo_test_fixture", "synthetic_test_export")
NEGATIVE_CONTROL = {"liveSample": False, "productionCounts": False, "dbWrite": False, "modelChange": False,
                    "applied": False, "productionEvidence": False}


def completeness(provider: str) -> dict[str, str]:
    spec = ofe.PROVIDERS.get(provider) or {}
    if spec.get("single_response"):
        return {"class": "single_response_source", "caveat": "completeness unverifiable; a single response is never evidence of completeness"}
    if spec.get("unsampled") or not spec:
        return {"class": "unknown_unsampled", "caveat": "unsampled until supplied exports exist"}
    return {"class": "provider_proven_total", "caveat": "provider reports a total (established fact, not re-derived here)"}


def _repo_file(rel: Any) -> Path:
    p = Path(str(rel or ""))
    if not rel or p.is_absolute() or ".." in p.parts:
        raise ValueError(f"export path must be repo-relative without '..': {rel!r}")
    full = REPO_ROOT / p
    if not full.is_file():
        raise ValueError(f"export not found: {rel}")
    return full


def check_sampling(doc: Any) -> dict[str, Any]:
    if not isinstance(doc, dict) or doc.get("contractVersion") != SAMPLING_CONTRACT or not isinstance(doc.get("providers"), dict):
        raise ValueError(f"sampling: contractVersion must be {SAMPLING_CONTRACT!r} with a providers object")
    for p, e in doc["providers"].items():
        status, exports = (e or {}).get("status"), (e or {}).get("exports") or []
        if status not in ("sampled", "unsampled"):
            raise ValueError(f"sampling: {p} status must be sampled or unsampled")
        if (status == "sampled") != bool(exports):
            raise ValueError(f"sampling: {p} is {status} but lists {len(exports)} export(s)")
        for x in exports:
            if x.get("origin") not in ORIGINS or not isinstance(x.get("items"), str):
                raise ValueError(f"sampling: {p} export needs origin in {ORIGINS} and an items selector")
            _repo_file(x.get("path"))
    return doc


def _items(payload: Any, selector: str) -> list[tuple[str, Any]]:
    """'$' = top-level list; 'jobs'; 'pages[*].body.content'. Returns (exact path, item) pairs."""
    nodes: list[tuple[str, Any]] = [("", payload)]
    for part in ([] if selector == "$" else selector.split(".")):
        many, name = part.endswith("[*]"), part[:-3] if part.endswith("[*]") else part
        nxt = []
        for path, n in nodes:
            v = n.get(name) if isinstance(n, dict) else None
            base = f"{path}.{name}" if path else name
            if many:
                nxt += [(f"{base}[{i}]", x) for i, x in enumerate(v or [])]
            else:
                nxt.append((base, v))
        nodes = nxt
    out = []
    for path, n in nodes:
        out += [(f"{path}[{i}]", x) for i, x in enumerate(n)] if isinstance(n, list) else []
    return out


def _find(node: Any, keys: tuple[str, ...], path: str) -> list[tuple[str, Any]]:
    hits = []
    if isinstance(node, dict):
        for k, v in node.items():
            here = f"{path}.{k}"
            if k in keys:
                hits.append((here, v))
            hits += _find(v, keys, here)
    elif isinstance(node, list):
        for i, v in enumerate(node):
            hits += _find(v, keys, f"{path}[{i}]")
    return hits


def classify(provider: str, entry: dict[str, Any] | None) -> dict[str, Any]:
    if not entry or entry["status"] == "unsampled":
        return {f: {"class": "unknown_unsampled", "evidence": []} for f in FIELDS}  # never absent: nothing was scanned
    loaded = [(x, _items(json.loads(_repo_file(x["path"]).read_text(encoding="utf-8")), x["items"])) for x in entry["exports"]]
    out = {}
    for field, keys in FIELDS.items():
        evidence, native = [], False
        for x, items in loaded:
            per_item = [_find(item, keys, path) for path, item in items]
            valued = [p for hits in per_item for p, v in hits if v is not None]
            native |= bool(valued)
            evidence.append({"export": x["path"], "origin": x["origin"], "itemsScanned": len(items),
                             "itemsWithValue": sum(1 for hits in per_item if any(v is not None for _, v in hits)),
                             "payloadPaths": valued[:3],
                             "keysPresentNullOnly": sorted(p for hits in per_item for p, v in hits if v is None)[:3]})
        out[field] = {"class": "native_supplied" if native else "absent_in_payload", "evidence": evidence}
    return out


def _tokens(path: str) -> list[tuple[str, str]] | None:
    """'jobs[0].applicantCount' -> [('jobs',''), ('','0'), ('applicantCount','')]; None when malformed."""
    out, i, n = [], 0, len(path)
    while i < n:
        if path[i] == "." and i + 1 < n and path[i + 1] not in ".[":
            i += 1
        elif path[i] == "[":
            j = path.find("]", i)
            if j < 0 or not path[i + 1:j].isdigit():
                return None
            out.append(("", path[i + 1:j]))
            i = j + 1
        elif path[i] in ".]":
            return None
        else:
            j = i
            while j < n and path[j] not in ".[":
                j += 1
            out.append((path[i:j], ""))
            i = j
    return out or None


def _resolve(payload: Any, path: str) -> tuple[bool, Any, str | None]:
    node, last = payload, None
    tokens = _tokens(str(path))
    if tokens is None:
        return False, None, None
    for key, idx in tokens:
        if key:
            if not isinstance(node, dict) or key not in node:
                return False, None, None
            node, last = node[key], key
        else:
            if not isinstance(node, list) or int(idx) >= len(node):
                return False, None, None
            node = node[int(idx)]
    return True, node, last


def guard(claims: dict[str, Any], sampling: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(claims, dict) or claims.get("contractVersion") != CLAIMS_CONTRACT or not isinstance(claims.get("rows"), list):
        raise ValueError(f"claims: contractVersion must be {CLAIMS_CONTRACT!r} with a rows list")
    accepted, rejected = [], []
    for i, r in enumerate(claims["rows"]):
        row_id = str(r.get("rowId") or f"row {i}")
        provider, field, prov = str(r.get("provider") or "").lower(), r.get("field"), r.get("provenance") or {}
        entry = sampling["providers"].get(provider) or {}
        exports = {x["path"]: x for x in entry.get("exports") or []}
        reason = None
        if field not in FIELDS:
            reason = f"unknown field {field!r}"
        elif entry.get("status") != "sampled":
            reason = f"provider {provider or '?'} is unsampled: no payload to trace"
        elif not prov.get("export") or not prov.get("payloadPath"):
            reason = "no payload path given"
        elif prov["export"] not in exports:
            reason = f"export {prov['export']} is not listed for {provider}"
        else:
            ok, value, key = _resolve(json.loads(_repo_file(prov["export"]).read_text(encoding="utf-8")), prov["payloadPath"])
            if not ok:
                reason = f"payload path {prov['payloadPath']} not found in {prov['export']}"
            elif key not in FIELDS[field]:
                reason = f"payload path ends at {key!r}, not a {field} key"
            elif value is None or value != r.get("value"):
                reason = "claimed value does not equal the payload value"
        if reason:
            rejected.append({"rowId": row_id, "verdict": "manufactured", "reason": reason})
        else:
            accepted.append(row_id)
    return {"checked": len(claims["rows"]), "accepted": accepted, "rejected": rejected}


def evaluate(sampling: dict[str, Any], claims: dict[str, Any] | None = None) -> dict[str, Any]:
    check_sampling(sampling)
    providers = sorted(set(sampling["providers"]) | set(ofe.PROVIDERS))
    rows = {}
    for p in providers:
        entry = sampling["providers"].get(p)
        exports = (entry or {}).get("exports") or []
        origins = sorted({x["origin"] for x in exports})
        rows[p] = {"provider": p, "status": (entry or {}).get("status", "unsampled"), "listedInSampling": entry is not None,
                   "completeness": completeness(p), "exportOrigins": origins,
                   "establishesProviderFact": bool(origins) and origins == ["supplied_export"],
                   "sourceKeys": sorted({f"{p}:{x['board']}".lower() for x in exports if x.get("board")}),
                   "fields": classify(p, entry)}
    native = {p: sorted(f for f, v in r["fields"].items() if v["class"] == "native_supplied") for p, r in rows.items()}
    sampled = [p for p, r in rows.items() if r["status"] == "sampled"]
    summary = {"providersSampled": sampled, "providersUnsampled": [p for p in providers if p not in sampled],
               "nativeFieldsByProvider": native,
               "fieldsNeverSuppliedInSampledExports": sorted(f for f in FIELDS if sampled and not any(f in native[p] for p in sampled)),
               "unknown": [f"{p}.{f}" for p, r in rows.items() for f, v in r["fields"].items() if v["class"] == "unknown_unsampled"],
               "providerFactsEstablished": any(r["establishesProviderFact"] for r in rows.values()),
               "note": "absent_in_payload is not zero; unknown_unsampled is not absent; only supplied_export rows establish provider facts"}
    return {"contractVersion": CONTRACT_VERSION, "status": STATUS, "mode": "dry_run", "evidenceBasis": EVIDENCE_BASIS,
            **NEGATIVE_CONTROL, "fieldKeys": {f: list(k) for f, k in FIELDS.items()}, "providers": rows, "summary": summary,
            "manufactureGuard": guard(claims, sampling) if claims is not None else None,
            "ownerGated": ["sampling real providers", "jobs-model or DB change", "source completeness beyond established facts"]}


def summarize(b: dict[str, Any]) -> str:
    s = b["summary"]
    lines = [f"# Applicant and hidden-flag provenance ({b['status']}, {b['contractVersion']})", "",
             f"All rows are {b['evidenceBasis']}. Provider facts established: {str(s['providerFactsEstablished']).lower()}.", "",
             "| provider | status | origins | completeness | " + " | ".join(FIELDS) + " |", "|---|---|---|---|" + "---|" * len(FIELDS)]
    for p, r in b["providers"].items():
        lines.append(f"| {p} | {r['status']} | {', '.join(r['exportOrigins']) or '-'} | {r['completeness']['class']} | "
                     + " | ".join(r["fields"][f]["class"] for f in FIELDS) + " |")
    g = b["manufactureGuard"]
    if g:
        lines += ["", f"## Manufacture guard: {len(g['accepted'])} accepted, {len(g['rejected'])} rejected", ""]
        lines += [f"- {x['rowId']}: {x['verdict']} ({x['reason']})" for x in g["rejected"]] or ["- none rejected"]
    lines += ["", "Owner-gated, not claimed here: " + ", ".join(b["ownerGated"]) + "."]
    return "\n".join(lines) + "\n"


def run(sampling_path: Path, claims_path: Path | None, out_dir: Path) -> dict[str, Any]:
    """Writes exactly applicant_provenance.json and applicant_provenance_summary.md into out_dir and nothing else."""
    read = lambda p: json.loads(Path(p).read_text(encoding="utf-8"))  # noqa: E731
    bundle = evaluate(read(sampling_path), read(claims_path) if claims_path else None)
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "applicant_provenance.json").write_bytes((json.dumps(bundle, sort_keys=True, indent=2) + "\n").encode("utf-8"))
    (out_dir / "applicant_provenance_summary.md").write_bytes(summarize(bundle).encode("utf-8"))
    return bundle


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Offline (dry-run only) applicant and hidden-flag provenance evaluator.")
    ap.add_argument("--sampling", required=True, type=Path)
    ap.add_argument("--claims", type=Path)
    ap.add_argument("--out-dir", required=True, type=Path)
    a = ap.parse_args(argv)
    sys.stdout.write(summarize(run(a.sampling, a.claims, a.out_dir)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
