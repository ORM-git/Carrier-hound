import { describe, expect, it } from "vitest";
import {
  readSignupDestination,
  signupDestinationFromRedirect,
} from "../signupDestination";

describe("the destination a sign-up carries through the mailbox", () => {
  it("reads the cookie the sign-up wrote, encoded the way a browser stores it", () => {
    expect(readSignupDestination(`other=1; cm_signup_next=${encodeURIComponent("/demo?demo=1")}`)).toBe("/demo?demo=1");
    expect(readSignupDestination("cm_signup_next=%2Fjobs")).toBe("/jobs");
  });

  it("reads a value the cookie layer encoded twice, which is what the live build wrote", () => {
    // Owner walk, 19 Dec 2026: the signup route pre-encoded the destination and the cookie layer encoded it again, so
    // the browser held %252Fdemo%253Fdemo%253D1 and one decode left %2Fdemo%3Fdemo%3D1 - rejected, and the reader was
    // sent to /jobs. Both encodings have to read the same.
    expect(readSignupDestination("cm_signup_next=%252Fdemo%253Fdemo%253D1")).toBe("/demo?demo=1");
    expect(readSignupDestination("cm_signup_next=%2Fdemo%3Fdemo%3D1")).toBe("/demo?demo=1");
    expect(readSignupDestination("cm_signup_next=/demo?demo=1")).toBe("/demo?demo=1");
  });

  it("answers nothing for a missing cookie, a cookie it will not carry, or a lookalike name", () => {
    expect(readSignupDestination("")).toBe("");
    expect(readSignupDestination(null)).toBe("");
    expect(readSignupDestination("cm_signup_next=%2F%2Fevil.example")).toBe("");
    expect(readSignupDestination("cm_signup_next=%2Fsignup")).toBe("");
    expect(readSignupDestination("xcm_signup_next=%2Fjobs")).toBe("");
  });

  it("takes the destination from the redirect URL the mailbox is handed", () => {
    expect(signupDestinationFromRedirect("https://careermonke.com/auth/callback?returnTo=%2Fdemo%3Fdemo%3D1")).toBe(
      "/demo?demo=1"
    );
    expect(signupDestinationFromRedirect("https://careermonke.com/auth/callback?returnTo=%2Fjobs")).toBe("/jobs");
    expect(signupDestinationFromRedirect("https://careermonke.com/auth/callback")).toBe("");
    expect(signupDestinationFromRedirect("https://careermonke.com/auth/callback?returnTo=%2F%2Fevil.example")).toBe("");
    expect(signupDestinationFromRedirect(null)).toBe("");
    expect(signupDestinationFromRedirect("not a url")).toBe("");
  });
});
