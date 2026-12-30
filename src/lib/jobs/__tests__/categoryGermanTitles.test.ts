import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

/**
 * The German fallback, pinned so it can be shown to fire rather than only to not disturb anything.
 *
 * The block maps a closed list of German role stems to categories that already exist, and it runs LAST - after every
 * specific discipline branch and immediately before the `other` fallback. The cells below exist because a green suite
 * that no cell exercises is what a block that never fires also produces: "the diff adds no cell and nothing went red"
 * is not evidence that the rule works.
 *
 * Measured on the corpus before the rule existed: 200 German-signal `other` rows keyed by id, 157 placeable in an
 * existing category (healthcare 61, construction-trades 35, logistics 13). The rule recovers 131 of the 157 and moves
 * 0 rows that should have stayed `other`. The rows here are drawn from that sample.
 */
describe("German titles: the fallback fires, and only on German titles", () => {
  it.each([
    // Gender notation only the German branch reads, and a stem no English branch claims.
    ["Pflegefachkraft (m/w/d) Stroke Unit", "healthcare"],
    // An umlaut plus a German-only stem; the English branches have no word for it.
    ["Hörakustiker für Lübeck-St. Jürgen", "healthcare"],
    // A German-only spelling with no umlaut and no notation - the fourth signal exists because this row has neither.
    ["Servicetechniker Schiffselektrik", "construction-trades"],
    // A compound that carries the domain in its prefix rather than in a following word.
    ["Kälteanlagenbauer / Mechatroniker als Servicetechniker Kältetechnik", "construction-trades"],
    ["Ausbildung zur Fachkraft für Lagerlogistik (m/w/d)", "logistics"],
    ["Buchhalter*in (m/w/d)", "finance"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });

  it.each([
    // No German signal at all: a taster placement names no role, and an English title must not reach the block.
    ["Schnupperpraktikum Industriemechaniker (m/w/d)", "other"],
    ["Initiativbewerbung (m/w/d)", "other"],
    // The exclusions are the design: a leadership word alone never decides, in German as in English. The hand read
    // called this row operations; the rule leaves it `other`, and the rule is right - `Betriebsleitung` names a level,
    // not a discipline, which is the same call the English branch makes for a bare manager.
    ["Betriebsleitung (m/w/d)", "other"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });

  it.each([
    // The collision that made the block run last: a discipline branch claims the title before the German list sees it.
    ["Sicherheitsingenieur (m/w/d)", "devops"],
    // An English phrase must never be placed by a German list - this one was, before the language gate.
    ["Cloud Solution Architect", "devops"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });
});
