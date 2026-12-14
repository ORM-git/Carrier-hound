import { describe, expect, it, vi } from "vitest";
import { resolveCompanyLogo } from "../logoResolver";

const LOOKUP = async () => [{ address: "93.184.216.34", family: 4 }];

function abortError() {
  const err = new Error("This operation was aborted");
  err.name = "AbortError";
  return err;
}

/** A fetch stub that records every URL it is asked for and answers from a table. */
function stubFetch(handler: (url: string) => Promise<Response> | Response) {
  const seen: string[] = [];
  const impl = (async (input: unknown) => {
    const url = String(input);
    seen.push(url);
    return handler(url);
  }) as unknown as typeof globalThis.fetch;
  return { impl, seen };
}

const FREE_SERVICE = /google\.com\/s2\/favicons|icons\.duckduckgo\.com|unavatar\.io/;

describe("homepage timeout skips the favicon-service tier", () => {
  it("does not ask the favicon services when the homepage never answers", async () => {
    const { impl, seen } = stubFetch((url) => {
      if (FREE_SERVICE.test(url)) return Promise.reject(abortError());
      // The company's own site hangs: this is the dead/blocked host the sweep keeps hitting.
      return Promise.reject(abortError());
    });

    const result = await resolveCompanyLogo(
      { id: "c1", name: "Hangs Ltd", domain: "hangs.example", slug: null, ats_type: null, logo_url: null } as never,
      [],
      { fetchImpl: impl, lookup: LOOKUP, requestTimeoutMs: 4000 }
    );

    expect(result).toBeNull();
    // The homepage was attempted (both the apex and the www form), and nothing beyond it.
    expect(seen.some((u) => u.startsWith("https://hangs.example"))).toBe(true);
    expect(seen.filter((u) => FREE_SERVICE.test(u))).toEqual([]);
  });

  it("still asks the favicon services when the homepage answers but offers no icon", async () => {
    const { impl, seen } = stubFetch((url) => {
      if (FREE_SERVICE.test(url)) return Promise.reject(abortError());
      // A real answer with no declared icon anywhere in it.
      return new Response("<html><head><title>Answers Ltd</title></head><body>hi</body></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });

    const result = await resolveCompanyLogo(
      { id: "c2", name: "Answers Ltd", domain: "answers.example", slug: null, ats_type: null, logo_url: null } as never,
      [],
      { fetchImpl: impl, lookup: LOOKUP, requestTimeoutMs: 4000 }
    );

    expect(result).toBeNull();
    // Homepage answered, so the fallback tier is still tried (it fails here, which is the point: it was tried).
    expect(seen.some((u) => FREE_SERVICE.test(u))).toBe(true);
  });

  it("keeps the normal path when the homepage answers with a usable icon", async () => {
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAFUlEQVR42u3BAQ0AAADCoPdPbQ43oAAAAAAAAAAAAAAAAAAAAAAAfg0mAAAB4x0ySAAAAABJRU5ErkJggg==",
      "base64"
    );
    const { impl, seen } = stubFetch((url) => {
      if (url.endsWith("/icon.png")) {
        return new Response(png, { status: 200, headers: { "content-type": "image/png" } });
      }
      if (FREE_SERVICE.test(url)) return Promise.reject(abortError());
      return new Response('<html><head><link rel="icon" href="/icon.png" sizes="64x64" /></head></html>', {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });

    const result = await resolveCompanyLogo(
      { id: "c3", name: "Icon Ltd", domain: "icon.example", slug: null, ats_type: null, logo_url: null } as never,
      [],
      { fetchImpl: impl, lookup: LOOKUP, requestTimeoutMs: 4000 }
    );

    expect(result?.source).toBe("homepage-icon");
    expect(seen.filter((u) => FREE_SERVICE.test(u))).toEqual([]);
  });
});
