#!/usr/bin/env python3
"""Semantic diff of the recorded PostgREST fixture.

A fresh recording can differ from the committed one only in JSON formatting inside a recorded
body (PostgREST renders array elements with a line break and indentation in some builds, the
committed file carries them compact). That churn is noise in a review, and it hides the change
that matters: a request key that appeared, disappeared, or answers differently.

Reads the committed file from git and the newly recorded file from the working tree, and prints:
  - keys added, keys removed
  - keys whose status, content-range or parsed body changed
  - whether the two files are byte-identical, and whether they are JSON-equal apart from
    formatting inside bodies
Exit code is always 0: this job reports, it does not gate. A human decides what to commit.
"""
import json
import subprocess
import sys

PATH = "src/lib/jobs/__tests__/fixtures/postgrest-source-visibility/recorded.json"


def load_committed():
    out = subprocess.run(["git", "show", f"HEAD:{PATH}"], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


def load_worktree():
    with open(PATH, encoding="utf-8") as fh:
        return json.load(fh)


def body_value(exchange):
    body = exchange.get("body")
    if body is None:
        return None
    try:
        return json.loads(body)
    except json.JSONDecodeError:
        return body


def main():
    committed = load_committed()
    fresh = load_worktree()

    added = sorted(set(fresh) - set(committed))
    removed = sorted(set(committed) - set(fresh))
    changed = []
    for key in sorted(set(fresh) & set(committed)):
        a, b = committed[key], fresh[key]
        if a.get("status") != b.get("status"):
            changed.append((key, f"status {a.get('status')} -> {b.get('status')}"))
        elif a.get("contentRange") != b.get("contentRange"):
            changed.append((key, f"content-range {a.get('contentRange')} -> {b.get('contentRange')}"))
        elif body_value(a) != body_value(b):
            changed.append((key, "response body changed"))

    raw_committed = subprocess.run(["git", "show", f"HEAD:{PATH}"], capture_output=True, text=True, check=True).stdout
    with open(PATH, encoding="utf-8") as fh:
        raw_fresh = fh.read()

    print(f"byte-identical: {raw_committed == raw_fresh}")
    print(f"json-equal: {committed == fresh}")
    print(f"keys committed={len(committed)} fresh={len(fresh)}")
    print(f"added={len(added)} removed={len(removed)} changed={len(changed)}")
    for key in added:
        print(f"  + {key}")
    for key in removed:
        print(f"  - {key}")
    for key, why in changed:
        print(f"  ~ {key} :: {why}")
    if not (added or removed or changed):
        print("no semantic change; any file diff is formatting only")
    return 0


if __name__ == "__main__":
    sys.exit(main())
