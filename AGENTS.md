# AGENTS.md

Instructions for coding agents working in this repository.

## Read the knowledge graph before you scan the repo

`.engram/` holds a local code knowledge graph, built by [Engram](https://www.npmjs.com/package/@sentropic/engram) from a tree-sitter AST pass. It runs on this machine: no code is sent anywhere and no API key is needed for code.

Before you search:

1. Read `.engram/GRAPH_REPORT.md` - god nodes, surprising connections, suggested questions.
2. Ask the graph instead of scanning the tree:
   - `engram query "<question>"` - how things connect
   - `engram path "<from>" "<to>"` - the shortest path between two symbols
   - `engram explain "<symbol>"` - one node's details
   - `engram summary` - compact first-hop orientation
3. Before editing a shared function, ask the graph what depends on it.

Do not grep or traverse the whole repository for a question the graph can answer. For anything the graph does not cover, use a targeted `git grep -n "<symbol>"`.

## Build the graph for the directory you are working in

Build the subtree the task lives in, not the whole repository:

```bash
engram update src/app/api        # writes src/app/api/.engram/
```

Read the `GRAPH_REPORT.md` from that build. Measured on 22 Dec 2026 on this repo, so you can pick the cheap path instead of guessing:

- All 2,918 code files: did not finish inside two minutes, four attempts. Do not start a whole-repo build before exploring.
- A 214-file subtree copied out of the repo: 2 seconds, 1,225 nodes.
- The same 214-file subtree built in place inside the repo: did not finish in 90 seconds even with `--no-description --no-label`. In-repo builds are slower than the file count suggests; the cause is not confirmed.

So: start a scoped build, and if it is still running after a couple of minutes, use the previous `.engram/GRAPH_REPORT.md` rather than waiting for it. The graph is a convenience, not a gate - nothing in the app, the tests or CI reads it.

## After you change files

Re-run `engram update <the directory you changed>` (or `npm run graph -- <directory>`). It rewrites `.engram/graph.json` and `.engram/GRAPH_REPORT.md` for that directory. It may also leave `batch-*.json` answer files under `.engram/`; they are optional.

`.engram/` is gitignored on purpose: the graph is a local build artifact and is never committed. Nothing in the app or in CI reads it, so a missing graph cannot break a build or a test.

## Installing it

`npm install` puts the CLI at `node_modules/.bin/engram`, and `npm run graph` uses that copy. Bare `npm run graph` builds the whole repository, which is the multi-minute case above; pass a directory to build one subtree. On a fresh clone the first build starts from nothing.
