/**
 * The Upstash command travels in the BODY, never in the request line (29 Dec 2026).
 *
 * `callOutcome` used to build `${base}/${args.map(encodeURIComponent).join("/")}`, so a SET put the whole serialized
 * entry in the URL path. A signed-in search entry is ~46 KB of JSON, and percent-encoding its quotes, braces and colons
 * makes it larger again, so the edge in front of Upstash answered HTTP 431 Request Header Fields Too Large and the
 * shared cache had never stored anything. Measured live on build 514f6f82be7c, three signed-in reads of
 * /api/jobs/search?limit=25: `rowscache` desc `store-refused-redis-HTTP-431` on all three.
 *
 * These cells exist because the old shape is exactly what a tidy-up puts back: a helper that joins the arguments into a
 * path looks cleaner than a JSON body, and nothing about it fails until the payload is big. The size cell below is the
 * regression - it is the one that goes red if anyone moves the command back into the url.
 */
import { afterEach, describe, expect, it } from "vitest";
import { getRedis, resetRedisForTests } from "../redis";

afterEach(() => {
  resetRedisForTests();
});

type Call = { url: string; init?: RequestInit };

function capture(): { calls: Call[]; fetchImpl: (url: string, init?: RequestInit) => Promise<Response> } {
  const calls: Call[] = [];
  return {
    calls,
    fetchImpl: async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ result: "OK" }), { status: 200 });
    },
  };
}

const adapter = (fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) =>
  getRedis({ url: "https://example.upstash.io", token: "t", fetchImpl });

describe("the Upstash command is carried in the body", () => {
  it("the path carries only the host and the command is a JSON array in the body", async () => {
    const { calls, fetchImpl } = capture();

    expect(await adapter(fetchImpl).set("k", "v", { exSeconds: 60 })).toBe(true);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://example.upstash.io/");
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual(["SET", "k", "v", "EX", 60]);
  });

  it("a value far too large for a request line still travels in the body and stays out of the url", async () => {
    const { calls, fetchImpl } = capture();
    // The shape that was refused: 50 KB with the characters JSON percent-encodes.
    const big = "x".repeat(50_000) + '"{}:,[]';

    expect(await adapter(fetchImpl).set("k", big)).toBe(true);

    expect(calls[0].url).toBe("https://example.upstash.io/");
    expect(calls[0].url.length).toBeLessThan(64);
    // Parsed, never substring-matched. `big` contains a quote, and the body escapes it as \" on the wire, so the raw
    // value is not a substring of the serialised body even when it round-trips exactly - which it does. A toContain here
    // failed for exactly that reason, and it would fail again on any value holding a quote, a backslash or a newline.
    const args = JSON.parse(String(calls[0].init?.body)) as string[];
    expect(args[0]).toBe("SET");
    expect(args[1]).toBe("k");
    expect(args[2]).toBe(big);
    expect(args[2].length).toBe(big.length);
    // Nothing was percent-encoded on the way out, because nothing had to survive a url.
    expect(String(calls[0].init?.body)).not.toContain("%22");
  });

  it("a value holding every character JSON escapes round-trips exactly, which is why no cell substring-matches a body", async () => {
    const { calls, fetchImpl } = capture();
    // Every character a serialised body rewrites: quote, backslash, newline, tab, and the punctuation that used to be
    // percent-encoded when the command lived in a url. Comparing the parsed value is the only assertion that survives all
    // of them, and the assertion this file keeps getting wrong is the one that tries to read the serialised text instead.
    const awkward = 'quote " backslash \\ newline \n tab \t brace {} colon : comma , slash /';

    expect(await adapter(fetchImpl).set("k", awkward)).toBe(true);

    const args = JSON.parse(String(calls[0].init?.body)) as string[];
    expect(args).toEqual(["SET", "k", awkward]);
    // The serialised body is not a reliable place to look for the value: this is the shape that used to be asserted.
    expect(String(calls[0].init?.body)).not.toContain(awkward);
  });

  it("GET carries no command in the url either, so a key containing a slash is not a path", async () => {
    const { calls, fetchImpl } = capture();

    await adapter(fetchImpl).get("a/b");

    expect(calls[0].url).toBe("https://example.upstash.io/");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual(["GET", "a/b"]);
  });

  it("declares JSON and still sends the bearer token", async () => {
    const { calls, fetchImpl } = capture();

    await adapter(fetchImpl).del("k");

    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers.Authorization).toBe("Bearer t");
  });

  it("a trailing slash on the configured url does not become a double slash", async () => {
    const { calls, fetchImpl } = capture();

    await getRedis({ url: "https://example.upstash.io/", token: "t", fetchImpl }).incr("k");

    expect(calls[0].url).toBe("https://example.upstash.io/");
  });
});
