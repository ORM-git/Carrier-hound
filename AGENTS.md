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

## After you change files

Run `npm run graph` (which is `engram update .`). It rebuilds the code graph and rewrites `.engram/graph.json` and `.engram/GRAPH_REPORT.md`. It may also leave `batch-*.json` answer files under `.engram/`; they are optional.

On the full tree the first build takes several minutes (the AST pass alone reads ~2,900 code files); on a subdirectory it takes seconds. Run it on demand, not on every save.

`.engram/` is gitignored on purpose: the graph is a local build artifact and is never committed. Nothing in the app or in CI reads it, so a missing graph cannot break a build or a test.

## Installing it

`npm install` puts the CLI at `node_modules/.bin/engram`, and `npm run graph` uses that copy. On a fresh clone the first `npm run graph` builds the graph from scratch.
