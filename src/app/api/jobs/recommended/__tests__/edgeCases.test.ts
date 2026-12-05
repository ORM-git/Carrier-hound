// Edge-case fixture suite for the wired Recommended contracts, run in every #1006 matrix state (T x C x P = 8).
// Fixtures and the contract each pins: fixtures/edgeCases.ts. Mocked Supabase + in-memory Redis (fixtures/routeHarness.ts).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { EDGE_CASES } from "./fixtures/edgeCases";
import { ENV, label, MATRIX_NOW, reset, setupEnv, STATES, type Get } from "./fixtures/routeHarness";

vi.mock("@supabase/supabase-js", async () => (await import("./fixtures/routeHarness")).supabaseModule());
vi.mock("@/lib/cache/redis", async () => (await import("./fixtures/routeHarness")).redisModule());
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let GET: Get;
beforeAll(async () => {
  setupEnv();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(MATRIX_NOW);
  GET = (await import("@/app/api/jobs/recommended/route")).GET;
});
afterAll(() => { vi.useRealTimers(); for (const k of ENV) delete process.env[k]; });

for (const c of EDGE_CASES) {
  describe(`${c.id} ${c.title}`, () => {
    for (const f of STATES.filter((s) => c.applies?.(s) ?? true)) {
      it(label(f), async () => { reset(f); await c.run(GET, f); });
    }
  });
}

describe("negative control: no network primitive in the edge suite, harness or rehearsal (AST)", () => {
  it("makes no network call and imports no http or cache client", async () => {
    const ts = await import("typescript");
    const files = ["edgeCases.test.ts", "flipRehearsal.test.ts", "fixtures/edgeCases.ts", "fixtures/routeHarness.ts"].map((f) => join(__dirname, f));
    const hits: string[] = [];
    for (const file of files) {
      const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      const visit = (n: import("typescript").Node) => {
        if ((ts.isCallExpression(n) || ts.isNewExpression(n)) && ts.isIdentifier(n.expression) && ["fetch", "XMLHttpRequest", "WebSocket", "EventSource"].includes(n.expression.text)) hits.push(`${file}: ${n.expression.text}`);
        const spec = ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) ? n.moduleSpecifier.text
          : ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteral(n.arguments[0]) ? (n.arguments[0] as import("typescript").StringLiteral).text : null;
        if (spec && /^(node:)?(http|https|net|tls|dgram|child_process)$|^(axios|node-fetch|undici|ioredis|redis|@upstash\/.*)$/.test(spec)) hits.push(`${file}: ${spec}`);
        ts.forEachChild(n, visit);
      };
      visit(sf);
    }
    expect(hits).toEqual([]);
  });
});
