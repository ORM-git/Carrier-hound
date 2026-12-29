/**
 * Step 1 must refuse an incomplete form exactly once, and the refusal must be the one the reader can see.
 *
 * `OnboardingStep1` refuses to call `onNext` when a role or a job type is missing, and says which row is missing
 * (step1MissingRequirement.test.tsx pins that behaviour). The page used to repeat the same condition in its own
 * `onNext` with a bare `return;`, which advanced nothing and said nothing. Two guards where one speaks is a silent
 * dead end for any caller that reaches the page's handler directly, and it was the only thing reddening the six
 * page-level cells that drive a mocked step.
 *
 * This is a wiring assertion over the source, in the same style as jobsOnboardingGateWiring.test.ts: it is not the
 * behaviour - the behaviour is the component's - it is a shape check that stops the second, silent guard coming back.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const page = readFileSync(resolve(__dirname, "../page.tsx"), "utf8");

describe("step 1 advances through one guard, the one that speaks", () => {
  it("does not repeat the employment-type check in the page's onNext", () => {
    const start = page.indexOf("onNext={async () => {");
    expect(start, "the step 1 Next handler must still be an inline async handler").toBeGreaterThan(-1);
    const advanceAt = page.indexOf("setCurrentStep(2);", start);
    expect(advanceAt, "the handler must still advance to step 2").toBeGreaterThan(start);
    // Everything the handler does BEFORE it starts work is a refusal: a condition here that returns is the press
    // being accepted and nothing moving. The paid path further down has its own returns, and they are errors the
    // reader is told about, so the slice stops where the handler begins its work.
    const workAt = page.indexOf("setProcessingError(null);", start);
    expect(workAt, "the handler must still clear the previous error first").toBeGreaterThan(start);
    const beforeWork = page.slice(start, workAt);
    expect(beforeWork).not.toMatch(/\breturn\b/);
    expect(beforeWork).not.toContain("employmentTypes.length");
    expect(beforeWork).not.toContain("roles.some");
  });

  it("keeps the component as the place that refuses, so this pins an absence rather than replacing it", () => {
    const step = readFileSync(resolve(__dirname, "../../../components/onboarding/OnboardingStep1.tsx"), "utf8");
    expect(step).toContain("missingRequirement()");
    expect(step).toContain("setShowMissing(true)");
  });
});
