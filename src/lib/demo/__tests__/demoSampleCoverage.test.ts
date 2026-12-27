/**
 * The sample has to be able to fill the page the constant asks for.
 *
 * 20 Dec, live on buildId befaeff2ba88: #2973 moved DEMO_GUEST_OPEN_IDS to 5, the mint caps the boundary at
 * Math.min(DEMO_GUEST_OPEN_IDS, ids.length), and the committed sample carried three rows per category - so every
 * guest still saw three open cards and the fix changed nothing a reader could see. The suite stayed green because it
 * pinned the constant and minted its own thirty synthetic ids; nothing read the sample the route actually serves.
 *
 * These cells read the committed sample and the token a real guest would receive. They are the assertion that would
 * have caught it, and they are what a regenerated sample has to satisfy.
 */
import { describe, expect, it } from "vitest";
import generatedSample from "@/lib/demo/demoSample.generated.json";
import pickerCategories from "@/lib/demo/pickerCategories.json";
import { DEMO_GUEST_MAX_IDS, DEMO_GUEST_OPEN_IDS, mintDemoSession, verifyDemoSession } from "@/lib/demo/demoSession";
import { isDemoSample, pickFromSample } from "@/lib/demo/demoSample";

const SECRET = "service-role-key-for-tests";
const CATEGORIES = pickerCategories as string[];

describe("the committed sample fills the guest page the constant asks for", () => {
  it("every picker category carries at least the open-card count", () => {
    expect(isDemoSample(generatedSample), "the committed sample is not the shape the reader expects").toBe(true);
    const sample = generatedSample as unknown as Parameters<typeof pickFromSample>[0];
    const short = CATEGORIES
      .map((category) => ({ category, rows: pickFromSample(sample, category, DEMO_GUEST_MAX_IDS).length }))
      .filter((entry) => entry.rows < DEMO_GUEST_OPEN_IDS);
    expect(
      short,
      `categories that cannot open ${DEMO_GUEST_OPEN_IDS} cards: regenerate with scripts/generate-demo-sample.mjs`,
    ).toEqual([]);
  });

  it("a guest token minted from a category's own rows carries the open-card boundary the constant names", async () => {
    const sample = generatedSample as unknown as Parameters<typeof pickFromSample>[0];
    for (const category of CATEGORIES) {
      const ids = pickFromSample(sample, category, DEMO_GUEST_MAX_IDS).map((row) => row.id);
      // The route's own expression, so a change to the cap is a change this cell sees.
      const token = await mintDemoSession({
        ids,
        category,
        secret: SECRET,
        scoreMode: "dummy",
        guest: true,
        openCards: Math.min(DEMO_GUEST_OPEN_IDS, ids.length),
      });
      const read = await verifyDemoSession(token, { secret: SECRET });
      expect(read, `${category}: the token did not verify`).not.toBeNull();
      expect(read!.openCards, `${category}: open cards in the minted token`).toBe(DEMO_GUEST_OPEN_IDS);
    }
  });
});
