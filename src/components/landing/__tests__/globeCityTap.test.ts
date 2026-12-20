// Owner item 7, 20 Dec 2026: "Globe -> view more -> jobs". The globe's copy says "Spin the globe, zoom into any city,
// and tap to see every live open role there", and until this change a tap only started a drag - nothing opened.
//
// These cells drive the wiring the canvas gets, not the render: the globe needs a WebGL context to start, so the
// decision and the wiring are kept out of the render (cityAtPoint, cityHref, createCityTaps) and proven directly here.
// The one that matters most is the drag: the drag and the tap share the same surface, and letting go of a spin must
// never teleport the reader to a city.
import { describe, expect, it, vi } from "vitest";
import { cityAtPoint, cityHref, createCityTaps } from "../../../../public/landing/cm-globe.js";

const RECT = { left: 0, top: 0, width: 400, height: 400 };
const canvas = { getBoundingClientRect: () => RECT };
const POINTS = [
  { x: 25, y: 50, city: "San Francisco", id: "sf-bay" },
  { x: 50, y: 50, city: "Bengaluru", id: "blr" },
];

function wire(overrides: { signedIn?: boolean; dragging?: boolean; points?: typeof POINTS; visible?: boolean } = {}) {
  const navigate = vi.fn();
  const taps = createCityTaps({
    canvas,
    getPoints: () => overrides.points ?? POINTS,
    isVisible: () => overrides.visible ?? true,
    hasSession: () => overrides.signedIn ?? true,
    navigate,
    isDragging: () => overrides.dragging ?? false,
  });
  return { taps, navigate };
}

describe("a tap on the globe opens that city's jobs", () => {
  it("a signed-in reader lands on the jobs for the city they tapped", () => {
    const { taps, navigate } = wire();
    // 100,200 on a 400x400 canvas is 25%,50% - the San Francisco hub.
    taps.click({ clientX: 100, clientY: 200 });
    expect(navigate).toHaveBeenCalledWith("/jobs?location=San%20Francisco");
  });

  it("a guest gets the sign-up form with that city carried as next", () => {
    const { taps, navigate } = wire({ signedIn: false });
    taps.click({ clientX: 100, clientY: 200 });
    // The next value is encoded once as a whole, so the sign-up page decodes it to "/jobs?location=San%20Francisco"
    // and the jobs page then reads "San Francisco" - a single encoding here would leave the %20 literal.
    expect(navigate).toHaveBeenCalledWith("/signup?next=%2Fjobs%3Flocation%3DSan%2520Francisco");
  });

  it("Enter and Space open the hub nearest the centre from the keyboard", () => {
    // The canvas is focusable and documents "use the arrow keys to spin"; a pointer-only way in is not a way in.
    for (const key of ["Enter", " "]) {
      const { taps, navigate } = wire();
      const preventDefault = vi.fn();
      taps.keyDown({ key, preventDefault });
      expect(preventDefault).toHaveBeenCalled();
      expect(navigate).toHaveBeenCalledWith("/jobs?location=Bengaluru");
    }
  });

  it("a drag that ends over a city does not navigate", () => {
    // The case that shares a surface with the spin: pointer down, move, release over a hub.
    const { taps, navigate } = wire({ dragging: true });
    taps.click({ clientX: 100, clientY: 200 });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("a tap on empty space does nothing", () => {
    const { taps, navigate } = wire();
    // 380,20 on the canvas is 95%,5% - far from both hubs.
    taps.click({ clientX: 380, clientY: 20 });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("a hub on the far side of the globe does nothing", () => {
    const { taps, navigate } = wire({ visible: false });
    taps.click({ clientX: 100, clientY: 200 });
    expect(navigate).not.toHaveBeenCalled();
  });

  it("the nearest hub wins when two are close together", () => {
    const points = [
      { x: 25, y: 50, city: "San Francisco", id: "sf-bay" },
      { x: 30, y: 50, city: "Tokyo", id: "tokyo" },
    ];
    expect(cityAtPoint(points, RECT, 108, 200, () => true)).toBe("San Francisco");
    expect(cityAtPoint(points, RECT, 124, 200, () => true)).toBe("Tokyo");
  });

  it("the href is the same one the jobs feed takes", () => {
    expect(cityHref("São Paulo", true)).toBe("/jobs?location=S%C3%A3o%20Paulo");
    expect(cityHref("São Paulo", false)).toBe("/signup?next=%2Fjobs%3Flocation%3DS%25C3%25A3o%2520Paulo");
  });
});
