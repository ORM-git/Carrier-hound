/**
 * Which pin a click belongs to, decided by the dot rather than by the DOM hit test.
 *
 * A pin's dot hangs off its own button box: the button is the label's box, and the dot is drawn at
 * its edge with a negative margin, so the pixel a reader aims at can belong to a neighbouring
 * label. On the live build that made the London dot open Dublin (QA, 16 Dec), and the only way to
 * notice was to read a city name the reader was not looking at.
 *
 * The dot is what a reader aims at, so the dot decides: the nearest dot centre within `radius` px
 * wins, and the caller keeps its DOM hit test only for clicks that are near no dot at all.
 */
export interface DotBox {
  left: number;
  top: number;
  width: number;
  height: number;
  /**
   * The pin is drawn nowhere a reader can aim: it is on the far side of the globe, or faded out.
   * Such a pin keeps its last layout box (the renderer skips it without moving it), so size alone
   * cannot rule it out - a stale box on the near side would otherwise take the click.
   */
  hidden?: boolean;
}

/** Index of the nearest drawn dot within `radius` px of the point, or -1 when none is that close. */
export function nearestDotIndex(dots: ReadonlyArray<DotBox | null | undefined>, x: number, y: number, radius = 12): number {
  let best = -1;
  let bestDist = radius * radius;
  for (let i = 0; i < dots.length; i++) {
    const box = dots[i];
    // A pin that is not on screen cannot be aimed at: no box at all, no size, or not visible.
    if (!box || box.hidden || !(box.width > 0) || !(box.height > 0)) continue;
    const dx = x - (box.left + box.width / 2);
    const dy = y - (box.top + box.height / 2);
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}
