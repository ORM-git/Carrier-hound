// Sentry CAREERMONKE-7, 13 events over two weeks, 2 readers, unhandled: "t.closest is not a function" from the
// jobs page's window keydown handler. A keydown dispatched on the document - nothing focused, which is the state a
// page is in until the reader clicks something - arrives with target === document, and document has no closest.
// The call site cast it `as HTMLElement | null`, which asserts a runtime type the event does not guarantee.
//
// These pin the guard, and the call sites too: the risk was the pages reading target.closest themselves, so each
// one is asserted from its own source, the way the scoreDebug gate asserts its route.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { closestEventTarget, isTextFieldEventTarget } from "@/lib/dom/closestEventTarget";

const closestTo = (match: Element | null) => ({ closest: () => match });

describe("an event target is only asked for closest when it has one", () => {
  it("does not throw when the target has no closest, and finds nothing", () => {
    // The case that crashed: document, as a keydown on an unfocused page carries it.
    expect(() => closestEventTarget({ addEventListener: () => {}, closest: undefined }, "#menuBtn")).not.toThrow();
    expect(closestEventTarget({ addEventListener: () => {} }, "#menuBtn")).toBeNull();
    expect(closestEventTarget(null, "#menuBtn")).toBeNull();
    expect(closestEventTarget(undefined, "#menuBtn")).toBeNull();
  });

  it("reads the answer from an Element-shaped target", () => {
    expect(closestEventTarget(closestTo({ tagName: "BUTTON" } as unknown as Element), "#menuBtn")).not.toBeNull();
    expect(closestEventTarget(closestTo(null), "#menuBtn")).toBeNull();
  });

  it("passes the selector through unchanged", () => {
    const asked: string[] = [];
    closestEventTarget({ closest: (selector: string) => { asked.push(selector); return null; } }, ".sheet,.board");
    expect(asked).toEqual([".sheet,.board"]);
  });

  it("treats a text field as a text field and anything else as not one", () => {
    expect(isTextFieldEventTarget(closestTo({ tagName: "INPUT" } as unknown as Element))).toBe(true);
    expect(isTextFieldEventTarget(closestTo(null))).toBe(false);
    expect(isTextFieldEventTarget({ addEventListener: () => {} })).toBe(false);
  });
});

describe("no call site reads closest off an untyped event target", () => {
  const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

  it("the jobs page asks the guard on its keydown handler", () => {
    const page = read("src/app/jobs/page.tsx");
    expect(page).not.toMatch(/target\?\.closest\(\s*["']input,textarea,select,\[contenteditable=true\]["']\s*\)/);
    expect(page).toMatch(/isTextFieldEventTarget\(event\.target\)/);
  });

  it("the globe's keydown handler asks the guard on both reads, not just the first", () => {
    // The second read used to be unguarded: the file checked e.target.closest for 'input' and then read
    // e.target.closest again three lines later, so a keydown on the document crashed at the second one.
    const runtime = read("src/components/radar/cmGlobe/runtime.ts");
    const start = runtime.indexOf("const onKeydown = e => {");
    expect(start).toBeGreaterThan(-1);
    const body = runtime.slice(start, runtime.indexOf("};", start) + 2);
    expect(body).not.toMatch(/e\.target\.closest\(/);
    expect(body).toMatch(/closestEventTarget\(e\.target, 'input'\)/);
    expect(body).toMatch(/closestEventTarget\(e\.target, '\.sheet,\.board,\.chips,\.tabs'\)/);
  });
});
