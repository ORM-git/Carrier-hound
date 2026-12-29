#!/usr/bin/env python3
"""Post a `review-gate` success for a pull request head, on the record.

The emergency path for the merge gate, and deliberately a workflow rather than an admin merge: the
reason is a required input, and it lands in the check summary where the pull request shows it. An
override that nobody can read afterwards is not an override, it is a silent bypass.

Refuses to run without a reason of at least a sentence, so "hotfix" is not enough to explain itself.
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request

CHECK_NAME = "review-gate"
MIN_REASON = 15


def main() -> int:
    repo = os.environ.get("REPO") or os.environ.get("GITHUB_REPOSITORY") or ""
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN") or ""
    number = os.environ.get("PR_NUMBER", "").strip()
    reason = (os.environ.get("REASON") or "").strip()
    actor = os.environ.get("ACTOR") or "unknown"

    if not repo or not token:
        print("review-gate-override: REPO and GH_TOKEN are required", file=sys.stderr)
        return 2
    if not number.isdigit():
        print("review-gate-override: pr must be a pull request number, got %r" % number, file=sys.stderr)
        return 2
    if len(reason) < MIN_REASON:
        print(
            "review-gate-override: a reason of at least %d characters is required, got %d"
            % (MIN_REASON, len(reason)),
            file=sys.stderr,
        )
        return 2

    base = "https://api.github.com/repos/" + repo
    headers = {
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.github+json",
        "User-Agent": "review-gate-override",
        "Content-Type": "application/json",
    }

    def call(method: str, path: str, body: dict | None = None):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(base + path, data=data, method=method, headers=headers)
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = response.read().decode()
        return json.loads(payload) if payload else None

    try:
        pull = call("GET", "/pulls/%s" % number)
    except urllib.error.HTTPError as error:
        print("review-gate-override: cannot read pull request %s (%s)" % (number, error.code), file=sys.stderr)
        return 1

    head = pull["head"]["sha"]
    summary = (
        "The review gate was overridden for this head by **%s** through the `Review Gate Override` "
        "workflow.\n\nReason given: %s\n\nThis check asserts nothing about the review: it records that a "
        "person chose to merge without a verdict at %s." % (actor, reason, head)
    )
    call(
        "POST",
        "/check-runs",
        {
            "name": CHECK_NAME,
            "head_sha": head,
            "status": "completed",
            "conclusion": "success",
            "output": {"title": "Review gate overridden by %s" % actor, "summary": summary},
        },
    )
    print("review-gate-override: posted a success for #%s at %s, on behalf of %s" % (number, head, actor))
    return 0


if __name__ == "__main__":
    sys.exit(main())
