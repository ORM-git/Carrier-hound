import { describe, expect, it } from "vitest";
import { nearestDotIndex, type DotBox } from "../dotHit";

/**
 * QA 16 Dec, live build, globe at rest with pin positions stable: the London dot opened Dublin three
 * times out of three, the Berlin dot opened Dublin, the Mumbai dot opened Chennai. The dot's box
 * starts outside its own button (London's button 122x48 at 502,355, its dot 11x11 at 496,374), so
 * where a neighbouring label covers that pixel the neighbour won the hit test.
 *
 * These cases take the measured geometry of that cluster and assert the rule the fix uses: a click
 * within the dot radius belongs to the nearest dot, whatever is stacked over it.
 */
const dot = (left: number, top: number, size = 11): DotBox => ({ left, top, width: size, height: size });

const cluster = {
  london: dot(496, 374),
  dublin: dot(420, 430),
  berlin: dot(640, 366),
  mumbai: dot(880, 470),
  chennai: dot(905, 505),
};
const order: Array<keyof typeof cluster> = ["london", "dublin", "berlin", "mumbai", "chennai"];
const boxes = order.map((k) => cluster[k]);

describe("a click belongs to the dot it lands on", () => {
  it("the London dot opens London, not the Dublin label stacked over it", () => {
    expect(nearestDotIndex(boxes, 496 + 5.5, 374 + 5.5)).toBe(0);
  });

  it("every dot in the cluster opens its own city at its own centre", () => {
    boxes.forEach((box, i) => {
      expect(nearestDotIndex(boxes, box.left + box.width / 2, box.top + box.height / 2)).toBe(i);
    });
  });

  it("a click away from every dot returns -1, so the caller keeps its own hit test", () => {
    expect(nearestDotIndex(boxes, 470, 352)).toBe(-1);
  });

  it("the nearest dot wins when two are close together", () => {
    const close = [dot(100, 100), dot(108, 100)];
    expect(nearestDotIndex(close, 102, 105)).toBe(0);
    expect(nearestDotIndex(close, 110, 105)).toBe(1);
  });

  it("a dot that is not on screen cannot be aimed at", () => {
    const hidden: Array<DotBox | null> = [null, dot(0, 0, 0), dot(200, 200)];
    expect(nearestDotIndex(hidden, 0, 0)).toBe(-1);
    expect(nearestDotIndex(hidden, 205, 205)).toBe(2);
  });

  it("a click just outside the radius falls through to the DOM", () => {
    const one = [dot(100, 100)];
    expect(nearestDotIndex(one, 100 + 5.5 + 13, 100 + 5.5)).toBe(-1);
  });

  it("a pin on the far side of the globe does not take a click from the dot in front of it", () => {
    // The renderer skips a far-side pin without moving it, so it keeps a real box at a stale spot.
    const hiddenBehind = { ...dot(496, 374), hidden: true };
    const inFront = dot(496, 374);
    expect(nearestDotIndex([hiddenBehind, inFront], 501.5, 379.5)).toBe(1);
  });

  it("a far-side pin is ruled out by its visibility, not by having no box", () => {
    // Same size as a real dot, same pixel, but not drawn: the caller must fall through to the DOM.
    expect(nearestDotIndex([{ ...dot(496, 374), hidden: true }], 501.5, 379.5)).toBe(-1);
  });
});
