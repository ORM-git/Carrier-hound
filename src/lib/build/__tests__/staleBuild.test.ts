import { describe, expect, it } from "vitest";
import {
  CHUNK_RELOAD_KEY,
  STALE_BUILD_RELOAD_KEY,
  checkForNewBuild,
  decideBuildReload,
  reloadOnceForFailedChunk,
} from "../staleBuild";

// The live failure this covers (29 Dec 2026): a tab open across a deploy kept its build, the reader clicked Pricing,
// and the pane came up empty under a shell that was already painted. The rule that makes the fix safe is that it
// reloads once and only once, so every case below is either "does it fire" or "does it refuse to fire again".

function memoryStorage(seed: Record<string, string> = {}) {
  const map = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => (map.has(key) ? (map.get(key) as string) : null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    snapshot: () => Object.fromEntries(map),
  };
}

describe("decideBuildReload", () => {
  it("leaves a tab alone when the server still serves the build it loaded", () => {
    expect(decideBuildReload({ ownBuildId: "aaa", servedBuildId: "aaa", lastReloadPair: null })).toEqual({
      reload: false,
      reason: "same-build",
    });
  });

  it("reloads a tab that is running a build the server no longer serves", () => {
    expect(decideBuildReload({ ownBuildId: "aaa", servedBuildId: "bbb", lastReloadPair: null })).toEqual({
      reload: true,
      reason: "build-changed",
      pair: "aaa->bbb",
    });
  });

  it("does not reload twice for the same pair, which is what a CDN serving a stale document would cause", () => {
    expect(decideBuildReload({ ownBuildId: "aaa", servedBuildId: "bbb", lastReloadPair: "aaa->bbb" })).toEqual({
      reload: false,
      reason: "already-reloaded",
    });
  });

  it("still reloads for a genuinely later deploy, because the pair has moved on", () => {
    // After the first reload this tab runs bbb; the next deploy serves ccc, which is a different pair.
    expect(decideBuildReload({ ownBuildId: "bbb", servedBuildId: "ccc", lastReloadPair: "aaa->bbb" })).toEqual({
      reload: true,
      reason: "build-changed",
      pair: "bbb->ccc",
    });
  });

  it("never reloads a build that carries no identity", () => {
    // Local dev and a preview built without the build variable report "unknown"; there is nothing to compare.
    expect(decideBuildReload({ ownBuildId: "unknown", servedBuildId: "bbb", lastReloadPair: null }).reload).toBe(false);
    expect(decideBuildReload({ ownBuildId: "", servedBuildId: "bbb", lastReloadPair: null }).reload).toBe(false);
  });

  it("never reloads on an answer that carries no build id", () => {
    expect(decideBuildReload({ ownBuildId: "aaa", servedBuildId: null, lastReloadPair: null })).toEqual({
      reload: false,
      reason: "no-answer",
    });
    expect(decideBuildReload({ ownBuildId: "aaa", servedBuildId: "", lastReloadPair: null }).reload).toBe(false);
  });
});

describe("checkForNewBuild", () => {
  it("reloads once and remembers the pair", async () => {
    const storage = memoryStorage();
    let reloads = 0;
    const deps = {
      ownBuildId: "aaa",
      storage,
      reload: () => {
        reloads += 1;
      },
      readServedBuildId: async () => "bbb",
    };

    await expect(checkForNewBuild(deps)).resolves.toBe("reloaded");
    expect(reloads).toBe(1);
    expect(storage.snapshot()[STALE_BUILD_RELOAD_KEY]).toBe("aaa->bbb");
  });

  it("does not reload a second time for the same build change", async () => {
    const storage = memoryStorage({ [STALE_BUILD_RELOAD_KEY]: "aaa->bbb" });
    let reloads = 0;
    await expect(
      checkForNewBuild({
        ownBuildId: "aaa",
        storage,
        reload: () => {
          reloads += 1;
        },
        readServedBuildId: async () => "bbb",
      }),
    ).resolves.toBe("kept");
    expect(reloads).toBe(0);
  });

  it("waits rather than reloading under a reader who is typing", async () => {
    const storage = memoryStorage();
    let reloads = 0;
    let asked = false;
    await expect(
      checkForNewBuild({
        ownBuildId: "aaa",
        storage,
        reload: () => {
          reloads += 1;
        },
        readServedBuildId: async () => {
          asked = true;
          return "bbb";
        },
        isBusy: () => true,
      }),
    ).resolves.toBe("kept");
    expect(reloads).toBe(0);
    // No marker is written either: the next look, when the reader is not typing, must still be able to fire.
    expect(asked).toBe(false);
    expect(storage.snapshot()[STALE_BUILD_RELOAD_KEY]).toBeUndefined();
  });

  it("stays put when the version read fails", async () => {
    let reloads = 0;
    await expect(
      checkForNewBuild({
        ownBuildId: "aaa",
        storage: memoryStorage(),
        reload: () => {
          reloads += 1;
        },
        readServedBuildId: async () => {
          throw new Error("offline");
        },
      }),
    ).resolves.toBe("kept");
    expect(reloads).toBe(0);
  });
});

describe("reloadOnceForFailedChunk", () => {
  it("reloads once for a route whose code failed to load, then refuses", () => {
    const storage = memoryStorage();
    let reloads = 0;
    const deps = {
      storage,
      reload: () => {
        reloads += 1;
      },
    };

    expect(reloadOnceForFailedChunk(deps)).toBe(true);
    expect(reloadOnceForFailedChunk(deps)).toBe(false);
    expect(reloads).toBe(1);
    expect(storage.snapshot()[CHUNK_RELOAD_KEY]).toBe("1");
  });
});
