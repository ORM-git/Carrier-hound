"""Secrets scan (scripts/analysis/sec_secrets_scan.py). Lives here so CI's pytest step runs it.
Planted fakes are ASSEMBLED AT RUNTIME (string joins) so this file never contains a key-shaped literal itself."""
import base64
import json
import shutil

import pytest

from scripts.analysis import sec_secrets_scan as s


def b64(obj) -> str:
    return base64.urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip("=")


def fake_jwt(role: str) -> str:
    return ".".join([b64({"alg": "HS256", "typ": "JWT"}), b64({"role": role, "iss": "supabase"}), "Zm9v" + "x" * 30])


PLANTED = {
    "stripe_live": "key = '" + "sk_" + "live_" + "4eC39HqLyjWDarjtT1zdp7dc" + "'",
    "razorpay_key": "RAZORPAY_KEY_ID=" + "rzp_" + "live_" + "Q8wZr2LmK7pX1v",
    "aws_access_key": "aws_access_key_id = " + "AK" + "IA" + "Z7Q2LMN4PRS6TUV8",
    "private_key_block": "-----BEGIN " + "RSA PRIVATE" + " KEY-----",
    "supabase_service_role_jwt": "SUPABASE_SERVICE_ROLE_KEY=" + fake_jwt("service" + "_role"),
    "jwt": "const t = '" + fake_jwt("anon") + "'",
    "high_entropy": "secret: '" + "q9X2vL7kP4mZ8wR1tY6uN3bC5hJ0aG" + "eF'",
}


@pytest.mark.parametrize("typ", sorted(PLANTED))
def test_planted_fake_is_caught(typ):
    assert (1, typ) in s.scan_text(PLANTED[typ])


@pytest.mark.parametrize("line", [
    "commit: 6e7339740f2a9c1b8d5e4f3a2b1c0d9e8f7a6b5c",               # hex hash
    "const id = '3fa85f64-5717-4562-b3fc-2c963f66afa6'",               # uuid
    "see https://github.com/ORM-git/Carrier-hound/pull/1098/files",    # url path
    "import { getServerEntitlement } from '@/lib/billing/entitlementServer';",
    "const SELECT = 'id, title, company, location, salary_min, salary_max';",
    "process.env.RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID_TEST;",  # env name, no value
    "// eyJ tokens are JWTs; never log them",
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",                        # long but low entropy
])
def test_benign_shapes_are_not_flagged(line):
    assert s.scan_text(line) == []


def test_findings_never_carry_the_value(tmp_path):
    (tmp_path / "a.ts").write_text(PLANTED["stripe_live"] + "\n", encoding="utf-8")
    r = s.scan(tmp_path, files=["a.ts"], entries=[])
    assert r["findings"] == [{"file": "a.ts", "line": 1, "type": "stripe_live"}]
    assert "live_4eC" not in json.dumps(r)


def test_allowlist_matches_by_glob_and_type_and_reports_unused(tmp_path):
    (tmp_path / "t").mkdir()
    (tmp_path / "t" / "x.test.ts").write_text(PLANTED["jwt"], encoding="utf-8")
    entries = [{"path": "t/*.test.ts", "type": "jwt", "reason": "fixture"},
               {"path": "t/*.test.ts", "type": "aws_access_key", "reason": "stale"}]
    r = s.scan(tmp_path, files=["t/x.test.ts"], entries=entries)
    assert r["findings"] == [] and len(r["allowlisted"]) == 1 and r["unused_allowlist"] == ["t/*.test.ts aws_access_key"]
    assert s.scan(tmp_path, files=["t/x.test.ts"], entries=entries[1:])["findings"]  # wrong type does not allow


def test_allowlist_entries_all_have_reasons():
    assert all(e["reason"].strip() for e in s.load_allowlist())


@pytest.mark.skipif(shutil.which("git") is None, reason="needs git ls-files")
def test_current_tree_has_no_unallowlisted_findings():
    r = s.scan()
    # report file:line:type only, never the value
    assert r["findings"] == [], "\n".join(f"{f['file']}:{f['line']} {f['type']}" for f in r["findings"])
