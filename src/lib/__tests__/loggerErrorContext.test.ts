import { describe, expect, it } from "vitest";
import { createLogger, redactContext } from "../observability/logger";

/**
 * A thrown Error must reach the log as itself.
 *
 * 20 Dec: a `serverTiming.push()` inside a catch-guarded block threw a TDZ ReferenceError, the catch logged
 * `{ error: err }`, and the line came out as `{"error":{}}` with a message naming a stage that had not failed. The
 * mechanism is redactContext's property walk: `message` and `stack` are non-enumerable on an Error, so the walk found
 * nothing. 57 catch blocks in src log the caught value this way, so the fix belongs in the walk.
 */
describe("the logger's context walk and thrown errors", () => {
  const line = (context: Record<string, unknown>) => {
    const lines: string[] = [];
    createLogger({ sink: (l) => lines.push(l), level: "warn" }).warn("boom", context);
    expect(lines.length).toBe(1);
    return JSON.parse(lines[0]);
  };

  it("logs a thrown error's name, its message and its top frames rather than an empty object", () => {
    let thrown: unknown = null;
    try {
      // A real error, thrown by the runtime, not a hand-built object: the defect is about what an Error carries, and
      // only a real one carries it the way a real throw does. This raises a TypeError from an undefined global rather
      // than a ReferenceError built with `new Function` - the repo's XSS guard forbids that sink across all of src/,
      // tests included, and it is right to: the cell only needs an Error with a real name, message and stack.
      (globalThis as any).__cm_logger_probe_that_does_not_exist__();
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(TypeError);

    const record = line({ error: thrown });
    expect(record.error, "the thrown error logged as an empty object").not.toEqual({});
    expect(record.error.name).toBe("TypeError");
    expect(typeof record.error.message).toBe("string");
    expect(record.error.message.length).toBeGreaterThan(0);
    expect(typeof record.error.stack).toBe("string");
    expect(record.error.stack).toContain("loggerErrorContext.test.ts");
    // Trimmed: the frames are joined with " | " and there are at most three of them.
    expect(record.error.stack.split(" | ").length).toBeLessThanOrEqual(3);
  });

  it("leaves a plain object's shape exactly as it was", () => {
    // A Supabase PostgrestError is a plain object with own enumerable fields, and it logged correctly before this
    // change. The change is additive for Errors only, so this shape must come out byte-identical.
    const postgrest = { message: "duplicate key value violates unique constraint", code: "23505", details: "Key (id)=(1)", hint: null };
    const record = line({ error: postgrest });
    expect(JSON.stringify(record.error)).toBe(JSON.stringify(postgrest));
  });

  it("keeps an error's own token-bearing fields redacted, including cause", () => {
    // `cause` set through the constructor is non-enumerable, which is the shape the walk cannot find on its own.
    const err = new Error("upstream refused", { cause: { authorization: "Bearer abc.def", detail: "kept" } });
    expect(Object.keys(err)).not.toContain("cause");
    const record = line({ error: err });
    expect(record.error.message).toBe("upstream refused");
    expect(record.error.cause.authorization).toBe("[REDACTED]");
    expect(record.error.cause.detail).toBe("kept");
    // And the direct call, which is what the rest of the repo reaches for.
    const direct = redactContext({ error: err }) as { error: { message: string } };
    expect(direct.error.message).toBe("upstream refused");
  });
});

describe("an error message is scrubbed before it is logged", () => {
  const line = (context: Record<string, unknown>) => {
    const lines: string[] = [];
    createLogger({ sink: (l) => lines.push(l), level: "warn" }).warn("boom", context);
    return JSON.parse(lines[0]);
  };

  it("replaces the credential shapes these services emit and keeps the text around them", () => {
    // Every shape here is one the app's own dependencies can interpolate into an error message: Groq/OpenAI keys,
    // GitHub tokens, a Slack bot token, a bearer header, a JWT, and a credential in a query string or JSON body.
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
    const message = [
      "upstream refused for key sk-proj-abcdefgh12345678",
      "and ghp_abcdefgh12345678 and xoxb-1234567890-abcdef",
      "with header Authorization: Bearer abc.def.ghi123456",
      "and jwt " + jwt,
      "and apikey=supersecretvalue and {\"token\":\"jsonsecretvalue\"}",
      "at handler (route.ts:42)",
    ].join(" ");
    const record = line({ error: new Error(message) });
    const logged: string = record.error.message;

    for (const secret of ["sk-proj-abcdefgh12345678", "ghp_abcdefgh12345678", "xoxb-1234567890-abcdef", "abc.def.ghi123456", jwt, "supersecretvalue", "jsonsecretvalue"]) {
      expect(logged, `leaked ${secret}`).not.toContain(secret);
    }
    // The surrounding text survives, so the line still says what failed and where.
    expect(logged).toContain("upstream refused for key [REDACTED]");
    expect(logged).toContain("Bearer [REDACTED]");
    expect(logged).toContain("apikey=[REDACTED]");
    expect(logged).toContain('"token":"[REDACTED]"');
    expect(logged).toContain("at handler (route.ts:42)");
    // And the frames are untouched: the scrubber must not eat a stack.
    expect(record.error.stack).toContain("loggerErrorContext.test.ts");
  });

  it("scrubs a cause's message too", () => {
    const cause = new Error("fetch failed: apikey=supersecretvalue");
    const record = line({ error: new Error("outer", { cause }) });
    expect(record.error.cause.message).toBe("fetch failed: apikey=[REDACTED]");
  });
});
