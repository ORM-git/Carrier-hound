"""Offline tests for the #890 _SKIP_HOSTS and #883 _THIRD_PARTY deny-list gates in activation_preflight."""

import json
import shutil
import socket
from pathlib import Path

import pytest

from scripts.scraper import activation_preflight as ap

FIX = Path(__file__).resolve().parent / "fixtures" / "preflight_deny_lists"
SKIP, THIRD = "scripts/scraper/ats_discovery.py", "scripts/scraper/seed_proposal.py"


def _blocked(*a, **k):
    raise AssertionError("network access attempted")


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    for name in ("connect", "connect_ex", "sendto", "sendall"):
        monkeypatch.setattr(socket.socket, name, _blocked)
    monkeypatch.setattr(socket, "create_connection", _blocked)
    monkeypatch.setattr(socket, "getaddrinfo", _blocked)


@pytest.fixture
def root(tmp_path):
    """A tree holding only the two deny-list files, as #890 and #883 ship them (excerpts of the PR heads)."""
    (tmp_path / "scripts" / "scraper").mkdir(parents=True)
    shutil.copy(FIX / "ats_discovery.py.excerpt", tmp_path / SKIP)
    shutil.copy(FIX / "seed_proposal.py.excerpt", tmp_path / THIRD)
    return tmp_path


def _reviewed():
    return json.loads(ap.REVIEWED_DENY_LISTS_PATH.read_text(encoding="utf-8"))


def _scan(root, reviewed=None):
    return ap.scan(root, ("scripts/scraper",), reviewed=reviewed)


def _list(report, name):
    return next(x for x in report["deny_list_review"]["lists"] if x["list"] == name)


def _edit(root, rel, old, new):
    p = root / rel
    text = p.read_text(encoding="utf-8")
    assert old in text
    p.write_text(text.replace(old, new), encoding="utf-8")


def test_1_current_lists_with_complete_review_pass(root):
    r = _scan(root)
    assert r["audit_passed"] is True and r["deny_list_review"]["status"] == "passed"
    for name, n in (("_SKIP_HOSTS", 22), ("_THIRD_PARTY", 13)):
        lst = _list(r, name)
        assert (lst["status"], lst["code_entries"], lst["reviewed_entries"], lst["ungated"], lst["stale"]) == ("passed", n, n, [], [])
    deny_hits = [h for h in r["hits"] if h["path"] in (SKIP, THIRD)]
    assert deny_hits and all(h["state"] == "disabled" for h in deny_hits)
    assert all(v["counts"]["active_code_path"] == 0 for v in r["summary"].values())


def test_1b_reviewed_file_shape():
    rv = _reviewed()
    assert rv["contract_version"] == "preflight-deny-list-review-v1"
    for name, path in (("_SKIP_HOSTS", SKIP), ("_THIRD_PARTY", THIRD)):
        lst = rv["lists"][name]
        assert lst["path"] == path
        entries = [e["entry"] for e in lst["entries"]]
        assert entries == sorted(entries) and len(entries) == len(set(entries))
        assert all(e["reason"].strip() and e["source_ref"].strip() for e in lst["entries"])


def test_2_new_skip_host_without_review_fails_and_names_it(root):
    _edit(root, SKIP, '"whatsapp.com")', '"whatsapp.com", "newjobboard.example")')
    r = _scan(root)
    assert r["audit_passed"] is False and r["deny_list_review"]["status"] == "failed"
    assert _list(r, "_SKIP_HOSTS")["ungated"] == [{"entry": "newjobboard.example", "list": "_SKIP_HOSTS", "path": SKIP, "line": 3}]
    assert _list(r, "_THIRD_PARTY")["status"] == "passed"  # the other gate is unaffected
    block = [h for h in r["hits"] if h["path"] == SKIP and h["line"] in (3, 4, 5, 6)]
    assert block and all(h["state"] == "active_code_path" and "newjobboard.example" in h["reason"] for h in block)


def test_3_new_third_party_entry_without_review_fails_and_names_it(root):
    _edit(root, THIRD, '"indeed.com")', '"indeed.com", "jobs-portal.example")')
    r = _scan(root)
    assert r["audit_passed"] is False
    assert _list(r, "_THIRD_PARTY")["ungated"] == [{"entry": "jobs-portal.example", "list": "_THIRD_PARTY", "path": THIRD, "line": 4}]
    assert _list(r, "_SKIP_HOSTS")["status"] == "passed"


def test_3b_blank_reason_counts_as_unreviewed(root):
    rv = _reviewed()
    rv["lists"]["_THIRD_PARTY"]["entries"][0]["reason"] = " "
    first = rv["lists"]["_THIRD_PARTY"]["entries"][0]["entry"]
    r = _scan(root, reviewed=rv)
    assert [u["entry"] for u in _list(r, "_THIRD_PARTY")["ungated"]] == [first] and not r["audit_passed"]


def test_4_unreviewed_mention_outside_the_list_still_fails_closed(root):
    p = root / SKIP
    p.write_text(p.read_text(encoding="utf-8") + '\nFALLBACK_BOARD = "https://www.linkedin.com/jobs"\n', encoding="utf-8")
    r = _scan(root)
    assert r["deny_list_review"]["status"] == "passed"  # both deny-list gates pass...
    stray = [h for h in r["hits"] if h["path"] == SKIP and "FALLBACK_BOARD" in h["evidence"]]
    assert [h["state"] for h in stray] == ["active_code_path"]  # ...and the stray mention still fails the audit
    assert r["audit_passed"] is False


def test_4b_non_literal_list_cannot_be_reviewed(root):
    _edit(root, SKIP, '_SKIP_HOSTS = (', '_SKIP_HOSTS = tuple(load_hosts()) or (')
    r = _scan(root)
    lst = _list(r, "_SKIP_HOSTS")
    assert lst["status"] == "failed" and "not a literal list" in lst["problems"][0] and not r["audit_passed"]


def test_5_reviewed_entry_missing_from_code_is_stale_warning(root):
    _edit(root, THIRD, '"crunchbase.com", ', "")
    r = _scan(root)
    lst = _list(r, "_THIRD_PARTY")
    assert lst["status"] == "passed" and lst["ungated"] == []
    assert lst["stale"] == [{"entry": "crunchbase.com", "list": "_THIRD_PARTY", "path": THIRD,
                             "source_ref": _reviewed()["lists"]["_THIRD_PARTY"]["entries"][2]["source_ref"]}]
    assert any("crunchbase.com" in w for w in r["deny_list_review"]["warnings"])
    assert _list(r, "_SKIP_HOSTS")["stale"] == [] and r["audit_passed"] is True  # stale never fails unrelated gates


def test_5b_absent_source_is_reported_not_silent(root):
    (root / SKIP).unlink()
    r = _scan(root)
    assert _list(r, "_SKIP_HOSTS")["status"] == "source_absent"
    assert any("source_absent" in w for w in r["deny_list_review"]["warnings"])
    assert _list(r, "_THIRD_PARTY")["status"] == "passed"
    _edit(root, THIRD, "_THIRD_PARTY = (", "_OTHER = (")
    assert _list(_scan(root), "_THIRD_PARTY")["status"] == "list_absent"


def test_5c_bad_reviewed_file_fails_closed(root):
    for bad in (None, {"contract_version": "v0"}, {"contract_version": ap.DENY_REVIEW_CONTRACT, "lists": {}}):
        r = _scan(root, reviewed=bad) if bad is not None else ap.scan(root, ("scripts/scraper",), reviewed={})
        assert r["deny_list_review"]["status"] == "failed" and r["audit_passed"] is False


def test_6_existing_gates_unchanged_on_this_checkout():
    r = ap.scan()
    for source in ("linkedin", "indeed", "jobspy"):
        assert r["summary"][source]["counts"]["active_code_path"] == 0
    assert r["audit_passed"] is True
    real = {x["list"]: x["status"] for x in r["deny_list_review"]["lists"]}
    for d in ap.DENY_LISTS:  # absent until #890/#883 merge; once present they must pass
        assert real[d["list"]] == ("passed" if (ap.REPO / d["path"]).is_file() else "source_absent")
    # the new gates touch only the two deny-list files: every other hit has the #943-only verdict, unchanged
    deny_paths = {d["path"] for d in ap.DENY_LISTS}
    key = lambda h: (h["path"], h["line"], h["source"])
    old = {key(h): h["state"] for h in ap.scan(gates=ap.GATES)["hits"] if h["path"] not in deny_paths}
    new = {key(h): h["state"] for h in r["hits"] if h["path"] not in deny_paths}
    assert old == new and old


def test_7_deterministic(root):
    a, b = _scan(root), _scan(root)
    assert json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def test_cli_exit_codes(root, monkeypatch, capsys):
    real_scan = ap.scan
    monkeypatch.setattr(ap, "scan", lambda: real_scan(root, ("scripts/scraper",)))
    assert ap.main(["--summary"]) == 0
    _edit(root, SKIP, '"whatsapp.com")', '"whatsapp.com", "newjobboard.example")')
    assert ap.main(["--summary"]) == 1
    assert "newjobboard.example" in capsys.readouterr().out
