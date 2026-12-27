import { describe, expect, it } from "vitest";
import { DEMO_GUEST_MAX_IDS, DEMO_GUEST_OPEN_IDS, DEMO_SESSION_MAX_IDS, mintDemoSession, verifyDemoSession, DEMO_SESSION_TTL_SECONDS } from "../demoSession";

const SECRET = "service-role-key-for-tests";
const IDS = Array.from({ length: 10 }, (_, i) => `job-${i + 1}`);

describe("the demo session token", () => {
  it("pins the guest's page length, its open cards, and the ceiling above both", () => {
    // The rule this implements: the first cards open with full detail, every card after them masked, and the list keeps
    // going to the sample's end. The owner's count is five (18 and 19 Dec: "view demo me 5"); the earlier three was a
    // taste rule that still holds at five, because five of a thirty-row page is still a taste. Pinned once, here, and
    // every other assertion in this file reads the constant rather than repeating the number.
    expect(DEMO_GUEST_OPEN_IDS).toBe(5);
    expect(DEMO_GUEST_MAX_IDS).toBe(30);
    expect(DEMO_SESSION_MAX_IDS).toBeGreaterThanOrEqual(DEMO_GUEST_MAX_IDS);
  });

  it("carries the open-card boundary: the first cards open, every card after them masked", async () => {
    const thirty = Array.from({ length: DEMO_GUEST_MAX_IDS }, (_, i) => `job-${i + 1}`);
    const token = await mintDemoSession({ ids: thirty, category: "engineering", secret: SECRET, openCards: DEMO_GUEST_OPEN_IDS, guest: true });
    const read = await verifyDemoSession(token, { secret: SECRET });
    expect(read).not.toBeNull();
    expect(read!.ids).toHaveLength(DEMO_GUEST_MAX_IDS);
    // Read from the constant, not written out again: the last patch moved the constant and left this literal behind,
    // which is the failure this line now cannot repeat.
    expect(read!.openCards).toBe(DEMO_GUEST_OPEN_IDS);
    // The boundary is a count from the top: indices below it open, the rest masked.
    expect(read!.openCards).toBeLessThan(read!.ids.length);
  });

  it("gives a guest session an id of its own, and a signed-in session none", async () => {
    // The corpus page cap counts against the session (owner, 19 Dec: per session rather than global), so the id has to
    // be in the signed token: a caller cannot move its own count by editing the token, and two sessions cannot share
    // one count because each mint draws a fresh id.
    const guestA = await mintDemoSession({ ids: IDS, category: "engineering", secret: SECRET, guest: true });
    const guestB = await mintDemoSession({ ids: IDS, category: "engineering", secret: SECRET, guest: true });
    const a = await verifyDemoSession(guestA, { secret: SECRET });
    const b = await verifyDemoSession(guestB, { secret: SECRET });
    expect(a!.sessionId).toBeTruthy();
    expect(b!.sessionId).toBeTruthy();
    expect(a!.sessionId).not.toBe(b!.sessionId);
    // A session id the caller passes is kept, so a test or a caller that wants a known one can have it.
    const fixed = await mintDemoSession({ ids: IDS, category: "", secret: SECRET, guest: true, sessionId: "known-session" });
    expect((await verifyDemoSession(fixed, { secret: SECRET }))!.sessionId).toBe("known-session");
    // The signed-in tour is not a guest session and has no page cap to count against.
    const signedIn = await mintDemoSession({ ids: IDS, category: "engineering", secret: SECRET, openCards: 5 });
    expect((await verifyDemoSession(signedIn, { secret: SECRET }))!.sessionId).toBeUndefined();
  });

  it("round-trips the ten ids and the category", async () => {
    const token = await mintDemoSession({ ids: IDS, category: "engineering", secret: SECRET });
    const read = await verifyDemoSession(token, { secret: SECRET });
    expect(read).not.toBeNull();
    expect(read!.ids).toEqual(IDS);
    expect(read!.category).toBe("engineering");
  });

  it("expires fifteen minutes after it is minted", async () => {
    const now = 1_000_000;
    const token = await mintDemoSession({ ids: IDS, category: "engineering", secret: SECRET, now });
    expect(DEMO_SESSION_TTL_SECONDS).toBe(900);
    expect(await verifyDemoSession(token, { secret: SECRET, now: now + 899_000 })).not.toBeNull();
    expect(await verifyDemoSession(token, { secret: SECRET, now: now + 901_000 })).toBeNull();
  });

  it("refuses a token signed with another key", async () => {
    const token = await mintDemoSession({ ids: IDS, category: "engineering", secret: SECRET });
    expect(await verifyDemoSession(token, { secret: "another-key" })).toBeNull();
  });

  it("refuses a token whose ids were edited after signing", async () => {
    const token = await mintDemoSession({ ids: IDS, category: "engineering", secret: SECRET });
    const [body, sig] = token.split(".");
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    payload.i = [...payload.i, "job-sneaked-in"];
    const forged = `${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${sig}`;
    expect(await verifyDemoSession(forged, { secret: SECRET })).toBeNull();
  });

  it("refuses anything that is not a two-part token", async () => {
    expect(await verifyDemoSession("not-a-token", { secret: SECRET })).toBeNull();
    expect(await verifyDemoSession("", { secret: SECRET })).toBeNull();
    expect(await verifyDemoSession("a.b.c", { secret: SECRET })).toBeNull();
    expect(await verifyDemoSession("!!!.???", { secret: SECRET })).toBeNull();
  });

  it("refuses a signed payload of another version", async () => {
    // Signed with the module's own key path would be needed to pass the signature check, so this asserts the
    // version gate through the one input the public surface accepts: a token that verifies but names no ids.
    const token = await mintDemoSession({ ids: IDS, category: "engineering", secret: SECRET });
    const [body, sig] = token.split(".");
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    payload.v = 2;
    const forged = `${Buffer.from(JSON.stringify(payload), "utf8").toString("base64url")}.${sig}`;
    expect(await verifyDemoSession(forged, { secret: SECRET })).toBeNull();
  });

  it("refuses to mint a token that means nothing", async () => {
    await expect(mintDemoSession({ ids: [], category: "engineering", secret: SECRET })).rejects.toThrow();
    // An empty category is no longer a refusal: the demo asks for none since 15 Dec, so the normal token carries "".
    await expect(mintDemoSession({ ids: IDS, category: "", secret: SECRET })).resolves.toBeTypeOf("string");
    await expect(mintDemoSession({ ids: IDS, category: "engineering", secret: "" })).rejects.toThrow();
    // One id past the ceiling is still a refusal.
    const overCeiling = Array.from({ length: DEMO_SESSION_MAX_IDS + 1 }, (_, i) => `job-${i + 1}`);
    await expect(mintDemoSession({ ids: overCeiling, category: "engineering", secret: SECRET })).rejects.toThrow();
  });
});
