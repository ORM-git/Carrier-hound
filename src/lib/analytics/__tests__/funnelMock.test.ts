/**
 * Guards `funnelMock` against falling behind the module it doubles: a new export on
 * `@/lib/analytics/funnel` must show up here, not as an undefined property inside whichever suite happens to
 * import the first caller of it.
 */
import { describe, expect, it } from "vitest";
import * as funnel from "../funnel";
import { funnelMock } from "./funnelMock";

describe("funnelMock", () => {
  const mocked = funnelMock() as Record<string, unknown>;
  const runtimeExports = Object.keys(funnel).filter((key) => key !== "default");

  it("covers every runtime export of the funnel module", () => {
    expect(runtimeExports.length).toBeGreaterThan(0);
    for (const key of runtimeExports) {
      expect(mocked, `funnelMock is missing ${key}`).toHaveProperty(key);
    }
  });

  it("mirrors FUNNEL_EVENTS exactly", () => {
    expect(mocked.FUNNEL_EVENTS).toEqual(funnel.FUNNEL_EVENTS);
  });
});
