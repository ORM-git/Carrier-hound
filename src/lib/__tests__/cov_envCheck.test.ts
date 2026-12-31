import { describe, expect, it } from "vitest";
import { checkRequiredEnv } from "../api/envCheck";

describe("cov: api/envCheck checkRequiredEnv", () => {
  it("returns null when every variable has a non-blank value", () => {
    expect(checkRequiredEnv({ A: "1", B: "x" }, "test")).toBeNull();
  });

  it("returns null for an empty map", () => {
    expect(checkRequiredEnv({}, "test")).toBeNull();
  });

  it("names the missing variable for an undefined value", () => {
    expect(checkRequiredEnv({ OK: "y", NEED: undefined }, "test")).toEqual({
      error: "Missing required environment variable: NEED",
      missingVariable: "NEED",
    });
  });

  it("says present but empty, and not missing, for empty and whitespace-only values", () => {
    for (const val of ["", "   ", "\t\n"]) {
      expect(checkRequiredEnv({ OK: "y", NEED: val }, "test")).toEqual({
        error: "Environment variable is present but empty: NEED",
        code: "ENV_EMPTY",
        emptyVariable: "NEED",
      });
    }
  });

  it("reports only the first missing variable in insertion order", () => {
    const res = checkRequiredEnv({ FIRST: undefined, SECOND: "" }, "test");
    expect(res?.missingVariable).toBe("FIRST");
  });

  it("never puts a value into the error", () => {
    const res = checkRequiredEnv({ SECRET_KEY: "s3cr3t-value", EMPTY: "" }, "test");
    expect(JSON.stringify(res)).not.toContain("s3cr3t-value");
  });

  it("keeps a value with surrounding whitespace as present", () => {
    expect(checkRequiredEnv({ A: "  v  " }, "test")).toBeNull();
  });
});
