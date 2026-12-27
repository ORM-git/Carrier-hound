import { describe, expect, it } from "vitest";
import { routeErrorContext } from "../routeErrorContext";

describe("routeErrorContext", () => {
  it("names the route, keeps the message first, and trims the stack to three frames", () => {
    const err = new Error("async__chunk_47185 is not defined");
    const payload = routeErrorContext("GET /api/jobs/search", err);
    expect(payload.route).toBe("GET /api/jobs/search");
    expect(payload.error).toBe("async__chunk_47185 is not defined");
    expect(payload.stack.split(" | ").length).toBeLessThanOrEqual(3);
    expect(payload.stack).not.toContain("async__chunk_47185");
    expect(payload.stack).toContain("routeErrorContext.test.ts");
  });

  it("still produces a usable line for a thrown string, a null, and an object with no stack", () => {
    expect(routeErrorContext("GET /api/x", "boom")).toEqual({ route: "GET /api/x", error: "boom", stack: "" });
    expect(routeErrorContext("GET /api/x", null).error).toBe("null");
    expect(routeErrorContext("GET /api/x", { message: "no stack here" })).toEqual({
      route: "GET /api/x",
      error: "no stack here",
      stack: "",
    });
  });
});
