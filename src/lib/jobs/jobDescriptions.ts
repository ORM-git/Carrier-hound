/**
 * Moved to ./descriptionRead (row 334). This file is a re-export only, kept for the length of this commit so the
 * import graph does not have to change in the same breath as the behaviour. It goes as soon as the next change touches
 * the description readers: a re-export that outlives its change is a second entry point.
 *
 * Nothing should import from here after this commit. The state-aware reader and the resolution rule both live in
 * ./descriptionRead, and the compiler will point at every caller that still reaches for a bare string map.
 */
export * from "./descriptionRead";
