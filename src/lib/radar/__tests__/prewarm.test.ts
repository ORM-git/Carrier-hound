import { describe, expect, it, vi, afterEach } from "vitest";
import { PREWARM_TEXTURE, prewarmGlobeTexture } from "../prewarm";

afterEach(() => { vi.unstubAllGlobals(); });

describe("radar prewarm", () => {
  it("starts the default map texture download", () => {
    const created: string[] = [];
    class FakeImage {
      decoding = "";
      set src(v: string) { created.push(v); }
    }
    vi.stubGlobal("Image", FakeImage as any);
    prewarmGlobeTexture();
    expect(created).toEqual([PREWARM_TEXTURE]);
    expect(PREWARM_TEXTURE.endsWith(".webp")).toBe(true);
  });

  it("is a no-op with no DOM", () => {
    vi.stubGlobal("Image", undefined);
    expect(() => prewarmGlobeTexture()).not.toThrow();
  });
});
