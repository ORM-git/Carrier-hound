import { describe, expect, it } from "vitest";
import { cleanAndTruncateDescription, stripHtml } from "../../../../scripts/utils/sanitizer";

/**
 * Row 351 (1 Jan 2027): greenhouse's API double-escapes its HTML, and the sanitiser stripped tags before decoding
 * entities. A body arriving as "&lt;p&gt;Real prose&lt;/p&gt;" therefore matched no tag, and the decode that followed
 * turned the escapes into literal markup, which was stored as text - six of 24 sampled rows. The fix is the order:
 * decode, then strip, with a tag pass strict enough that a decoded "<" in prose does not open a match.
 */
describe("stripHtml decodes before it strips", () => {
  it("turns an escaped greenhouse body into prose, with no tag text left in it", () => {
    const body = "&lt;p&gt;We are hiring a Backend Engineer.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Python&lt;/li&gt;&lt;/ul&gt;";
    const text = stripHtml(body);
    expect(text).not.toContain("<p>");
    expect(text).not.toContain("&lt;");
    expect(text).toContain("We are hiring a Backend Engineer.");
    expect(text).toContain("Python");
  });

  it("still strips real markup, and the description path agrees with the helper", () => {
    const body = "<p>Real prose</p><ul><li>Python</li></ul>";
    expect(stripHtml(body)).not.toContain("<");
    expect(stripHtml(body)).toContain("Real prose");
    expect(cleanAndTruncateDescription(body)).toBe(stripHtml(body));
  });

  it("keeps a decoded comparison sign as text instead of eating the line (the guard the order needs)", () => {
    // Decoding first makes "&lt;" a real "<". A loose <[^>]+> would swallow everything up to the next ">", so the tag
    // pass only opens on a letter, "/" or "!".
    expect(stripHtml("values &lt; 10 and ranges &gt; 20")).toBe("values < 10 and ranges > 20");
    expect(stripHtml("a < b")).toBe("a < b");
  });

  it("removes an escaped script block rather than storing its code as text", () => {
    expect(stripHtml("&lt;script&gt;alert(1)&lt;/script&gt;kept")).toBe("kept");
  });
});
