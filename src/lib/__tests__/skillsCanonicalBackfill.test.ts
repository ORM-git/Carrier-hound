import { describe, expect, it } from "vitest";
import { canonicalSkillsFor, shardOf } from "../../../scripts/backfill-skills-canonical";

/**
 * The canonical skills array is what retrieval joins on, so two properties matter more than any example: the same
 * skill spelled two ways must produce the same array, and every row must land in exactly one shard.
 */
describe("canonicalSkillsFor", () => {
  it("stores the match key, not the board's spelling", () => {
    expect(canonicalSkillsFor({ skills: ["ReactJS"] })).toContain("react");
    expect(canonicalSkillsFor({ skills: ["Postgres"] })).toContain("postgresql");
  });

  it("gives the same array whichever alias the posting used", () => {
    expect(canonicalSkillsFor({ skills: ["ReactJS", "NodeJS"] })).toEqual(canonicalSkillsFor({ skills: ["React", "Node.js"] }));
  });

  it("reads the description when the posting lists no skills, punctuation and all", () => {
    const out = canonicalSkillsFor({ description: "We use Python. Also (Docker) and Kubernetes: plus AWS! Every day." });
    expect(out).toEqual(expect.arrayContaining(["python", "docker", "kubernetes", "aws"]));
  });

  it("is sorted and de-duplicated", () => {
    const out = canonicalSkillsFor({ skills: ["React", "react", "ReactJS", "SQL"] });
    expect(out).toEqual([...out].sort());
    expect(new Set(out).size).toBe(out.length);
  });

  it("returns an empty array when the posting names nothing, which marks the row done", () => {
    expect(canonicalSkillsFor({ title: "Engineer" })).toEqual([]);
  });
});

describe("shardOf", () => {
  it("is stable for an id", () => {
    expect(shardOf("11111111-1111-1111-1111-111111111111", 12)).toBe(shardOf("11111111-1111-1111-1111-111111111111", 12));
  });

  it("spreads ids across every shard, so no shard is empty work", () => {
    const counts = new Array(12).fill(0);
    for (let i = 0; i < 5000; i++) counts[shardOf(`job-${i}`, 12)] += 1;
    expect(Math.min(...counts)).toBeGreaterThan(300); // 5000/12 = 417, so a floor of 300 is a real spread
    expect(Math.max(...counts)).toBeLessThan(540);
  });

  it("lands every id in exactly one shard", () => {
    const id = "22222222-2222-2222-2222-222222222222";
    const hits = Array.from({ length: 12 }, (_, s) => shardOf(id, 12) === s).filter(Boolean);
    expect(hits).toHaveLength(1);
  });
});
