/**
 * How many of the demo's ten cards are fully open while the tour runs.
 *
 * Owner, 15 Dec: "top six or seven cards fully open" for the tour, then one open card at the top once the reader is
 * back from pricing. Seven is the number he named first and the one the tour points at, so it is the number here.
 *
 * This is decided in the demo read, not in the page: the card trusts the row it is given, and `comp_masked` is the one
 * field that says whether a row may be open at all. A masked row is masked in every sense - no company, no logo, no
 * place, no pay - because the values are not in the payload for the three beyond the window, not merely hidden by CSS.
 */
export const DEMO_OPEN_CARD_COUNT = 7;

/** Is the row at this position (0-based, in the token's order) inside the open window? */
export function isDemoWindowOpen(index: number, openCount: number = DEMO_OPEN_CARD_COUNT): boolean {
  return Number.isFinite(index) && index >= 0 && index < openCount;
}
