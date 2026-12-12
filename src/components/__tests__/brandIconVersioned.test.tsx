import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import BrandIcon from "../BrandIcon";

describe("BrandIcon mark URL", () => {
  it("requests the square mark through the versioned URL, never the fixed path", () => {
    for (const variant of ["legacy", "new"] as const) {
      const html = renderToStaticMarkup(<BrandIcon variant={variant} />);
      // A bare /icon.png is cached immutable at the edge for a year: new artwork behind
      // that path is invisible until someone purges. The version is what prevents it.
      // next/image may route the src through the optimizer (/_next/image?url=%2Ficon.png%3Fv%3D...)
      // or, with images.unoptimized, emit it raw; decode so both shapes are checked the same way.
      const decoded = decodeURIComponent(html);
      expect(decoded).toContain("/icon.png?v=");
      expect(decoded).not.toMatch(/src="\/icon\.png"/);
    }
  });

  it("keeps the wide wordmark for the full variant", () => {
    const html = renderToStaticMarkup(<BrandIcon variant="full" />);
    expect(html).toContain("careermonke-logo-final.png");
  });
});
