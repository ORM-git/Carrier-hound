#!/usr/bin/env python3
"""Decide whether a pull request head carries a valid review verdict, and post the `review-gate` check.

The gate is the merge rule made mechanical: a merge into main must not be possible unless the reviewer
said GO at the head being merged. Branch protection can only require a check, so this turns the verdict
comments into one.

What counts as a valid GO, all of it required:

  * a verdict comment whose FIRST line is `VERDICT GO pr=<n> head=<sha> base=<sha> sig=<nonce>`
    (the reviewer's own format; anything else on that line - prose, a different shape - is not a verdict),
  * its head is a prefix of the pull request's live head, so a verdict for an older head is dead,
  * its sig equals a nonce that a `review request:` comment issued for that same head,
  * no later comment on the pull request contains a withdrawal (`withdraw`, `void`, `dead`,
    `superseded`, `do not merge`), which voids it.

The newest verdict wins, by comment time. Absence of a NO-GO is never a pass: with no verdict at all the
check fails, which is the point - fail closed.

`--dry-run` prints the decision and posts nothing, so the logic can be read against real comments before
anything is required to depend on it.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request

VERDICT = re.compile(
    r"^VERDICT (GO|NO-GO) pr=(\d+) head=([0-9a-f]{8,40}) base=([0-9a-f]{7,40})"
    r"(?: (?:nonce|sig)=([0-9a-f]{8,32}|head-bound))?$"
)
REQUEST = re.compile(
    r"^review request: head=([0-9a-f]{8,40}) nonce=([0-9a-f]{8,32}) base=([0-9a-f]{7,40})"
)
VOID = re.compile(r"withdraw|void|dead|superseded|do not merge", re.IGNORECASE)

CHECK_NAME = "review-gate"


class Api:
    def __init__(self, repo: str, token: str) -> None:
        self.base = "https://api.github.com/repos/" + repo
        self.token = token

    def call(self, method: str, path: str, body: dict | None = None):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(
            self.base + path,
            data=data,
            method=method,
            headers={
                "Authorization": "Bearer " + self.token,
                "Accept": "application/vnd.github+json",
                "User-Agent": "review-gate",
                "Content-Type": "application/json",
            },
        )
        with urllib.request.urlopen(request, timeout=30) as response:
            payload = response.read().decode()
        return json.loads(payload) if payload else None

    def comments(self, number: int) -> list[dict]:
        collected: list[dict] = []
        page = 1
        while True:
            chunk = self.call("GET", "/issues/%d/comments?per_page=100&page=%d" % (number, page))
            if not chunk:
                return collected
            collected.extend(chunk)
            if len(chunk) < 100:
                return collected
            page += 1


def decide(pr: dict, comments: list[dict]) -> tuple[bool, str, str]:
    """Return (ok, title, summary). Pure: takes the PR object and its comments, touches nothing."""
    number = pr["number"]
    head = pr["head"]["sha"]

    nonces: set[str] = set()
    for comment in comments:
        for line in (comment.get("body") or "").splitlines():
            match = REQUEST.match(line.strip())
            if match and head.startswith(match.group(1)):
                nonces.add(match.group(2))

    verdicts: list[tuple[str, re.Match]] = []
    for comment in comments:
        body = (comment.get("body") or "").strip()
        if not body:
            continue
        match = VERDICT.match(body.splitlines()[0].strip())
        if match and int(match.group(2)) == number:
            verdicts.append((comment.get("created_at") or "", match))

    if not verdicts:
        return (
            False,
            "No verdict at this head",
            "No `VERDICT` comment names %s. A merge needs a GO at the head being merged; "
            "request a review with a nonce for this head." % head[:12],
        )

    stamp, verdict = max(verdicts, key=lambda item: item[0])
    state, _, named_head, named_base, sig = verdict.groups()

    if state != "GO":
        return (
            False,
            "Newest verdict is NO-GO",
            "The newest verdict (%s, %s) is NO-GO for head %s base %s."
            % (stamp, verdict.group(1), named_head, named_base),
        )

    if not head.startswith(named_head):
        return (
            False,
            "Verdict names a different head",
            "The newest verdict (%s) is for head %s, but the live head is %s. A verdict counts only at "
            "the head it names." % (stamp, named_head, head),
        )

    if sig is None:
        return (
            False,
            "Verdict carries no nonce",
            "The verdict at %s has no `sig=`. A GO must sign a nonce issued for this head." % head[:12],
        )

    if sig == "head-bound":
        return (
            False,
            "Verdict is head-bound, not nonce-bound",
            "The verdict at %s says `sig=head-bound`. The gate requires the nonce a review request "
            "issued for this head." % head[:12],
        )

    if sig not in nonces:
        return (
            False,
            "Verdict signs a nonce not issued for this head",
            "The verdict at %s signs `%s`, which is not a nonce any `review request:` comment issued "
            "for head %s." % (head[:12], sig, head[:12]),
        )

    voids = [
        comment
        for comment in comments
        if (comment.get("created_at") or "") > stamp
        and VOID.search(comment.get("body") or "")
    ]
    if voids:
        return (
            False,
            "Verdict was voided after it landed",
            "A later comment at %s contains a withdrawal (%s), which voids the GO at %s."
            % (voids[0].get("created_at"), (voids[0].get("body") or "").strip().splitlines()[0][:80], stamp),
        )

    return (
        True,
        "GO at this head",
        "GO at %s, base %s, signed with the nonce issued for this head (%s)."
        % (head[:12], named_base, stamp),
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--number", type=int, default=None)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    repo = os.environ.get("REPO") or os.environ.get("GITHUB_REPOSITORY") or ""
    token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN") or ""
    raw_number = args.number if args.number is not None else os.environ.get("PR_NUMBER", "")
    if not repo or not token:
        print("review-gate: REPO and GH_TOKEN are required", file=sys.stderr)
        return 2
    if not str(raw_number).isdigit():
        print("review-gate: no pull request number in this event, nothing to gate")
        return 0

    number = int(raw_number)
    api = Api(repo, token)
    try:
        pr = api.call("GET", "/pulls/%d" % number)
    except urllib.error.HTTPError as error:
        if error.code == 404:
            print("review-gate: #%d is not a pull request, nothing to gate" % number)
            return 0
        raise

    head = pr["head"]["sha"]
    if pr.get("state") != "open":
        print("review-gate: #%d is %s, nothing to gate" % (number, pr.get("state")))
        return 0

    ok, title, summary = decide(pr, api.comments(number))
    print("review-gate: %s - %s" % ("GO" if ok else "NO", title))
    print(summary)
    if args.dry_run:
        return 0

    api.call(
        "POST",
        "/check-runs",
        {
            "name": CHECK_NAME,
            "head_sha": head,
            "status": "completed",
            "conclusion": "success" if ok else "failure",
            "output": {"title": title, "summary": summary},
        },
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
