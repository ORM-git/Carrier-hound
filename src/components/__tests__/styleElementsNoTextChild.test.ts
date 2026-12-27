import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(process.cwd(), "src");
const FORBIDDEN = ['"', "'", "&"];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "node_modules" || entry === "__tests__") continue;
      walk(full, out);
    } else if (entry.endsWith(".tsx")) {
      out.push(full);
    }
  }
  return out;
}

/**
 * A <style> element whose CSS is a JSX text child is serialised by React with
 * entity escaping on the server (" becomes &quot;, ' becomes &#x27;, & becomes
 * &amp;) and set raw on the client, so any quote or ampersand in that CSS
 * hydrates as a text-content mismatch: React discards the server HTML and
 * re-renders the page. That is the /pricing hydration failure of 11 Dec.
 *
 * React's raw inner-HTML sink is not an option here (the repo's XSS audit bans it
 * outside the JSON-LD component), so the property that keeps the two renders
 * identical is: no quote and no ampersand in the CSS of a style child. Where a
 * selector seems to need one, change what it selects - an attribute without a
 * value, for instance - rather than how the CSS is delivered.
 */
function styleBlockCss(file: string): { css: string; line: number }[] {
  const source = readFileSync(file, "utf8");
  const out: { css: string; line: number }[] = [];
  const blockRe = /<style\b[^>]*>([\s\S]*?)<\/style>/g;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(source)) !== null) {
    const line = source.slice(0, match.index).split("\n").length;
    let expr = (match[1] ?? "").trim();
    if (expr.startsWith("{") && expr.endsWith("}")) expr = expr.slice(1, -1).trim();
    if (/^[A-Za-z_$][\w$]*$/.test(expr)) {
      const constRe = new RegExp("const " + expr + "\\s*=\\s*`([\\s\\S]*?)`");
      const constMatch = constRe.exec(source);
      expr = constMatch ? constMatch[1] : "";
    }
    out.push({ css: expr, line });
  }
  return out;
}

describe("style elements in src", () => {
  it("are found at all, so the guard cannot pass by walking nothing", () => {
    const files = walk(ROOT);
    expect(files.length).toBeGreaterThan(100);
    const withStyle = files.filter((f) => styleBlockCss(f).length > 0);
    expect(withStyle.length).toBeGreaterThanOrEqual(4);
  });

  it("carry no quote and no ampersand in their CSS, so server and client text agree", () => {
    const offenders: string[] = [];
    for (const file of walk(ROOT)) {
      for (const block of styleBlockCss(file)) {
        const bad = FORBIDDEN.filter((ch) => block.css.includes(ch));
        if (bad.length > 0) {
          offenders.push(`${relative(process.cwd(), file)}:${block.line} (${bad.join(" ")})`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
