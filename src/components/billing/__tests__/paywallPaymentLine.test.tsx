// @vitest-environment jsdom
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import PaywallScreen from "../PaywallScreen";

afterEach(cleanup);

/* 30 Dec 2026: auto-renew is live, so "· no auto-renewal" beside the payment methods was false for every buyer. The
   line is user-visible and nothing pinned it. This asserts the sentence as it now reads, not only the absence of the
   old claim, so a rewrite has to come through this cell. */
it("the paywall lists the payment methods and claims nothing about auto-renewal", () => {
  const { container } = render(
    <PaywallScreen title="Unlock Full Job Details" subtitle="Upgrade to see verified employer names." />
  );
  const lines = Array.from(container.querySelectorAll("p.pay")).map((p) => (p.textContent || "").trim());
  expect(lines).toContain("UPI, RuPay, NetBanking and cards");
  expect(lines.join(" | ")).not.toContain("no auto-renewal");
});
