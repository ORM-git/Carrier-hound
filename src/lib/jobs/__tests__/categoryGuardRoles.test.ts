import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

/**
 * A guard is not a DevOps engineer (12 Dec).
 *
 * Measured live: 25 guard-role rows sat in devops - "Armed Security Professional", "Unarmed Security Site Lead",
 * and three titled exactly "Security Officer". The devops branch already had an exclusion for guards, but it hung
 * off the 'security' term alone, so a guard posting tagged 'cloud', 'platform' or 'infrastructure' matched one of
 * those three terms first and became devops. "Security Officer shows up under DevOps" is a confident wrong answer
 * on a live page: a guard looking for work is told they match a DevOps filter. Other is honest; devops is wrong.
 *
 * The other half of the rule matters as much: an information-security officer is a devops-adjacent role, and 105
 * rows titled "Information Systems Security Officer" / "Chief Information Security Officer" keep that answer. The
 * guard only claims titles that START with the guard role, or name the guard role outright, and it never claims a
 * title carrying a technical word - which is why a DLP/CASB engineer stays put.
 */
describe("guard roles do not become devops", () => {
  const guards: Array<[string, string[]]> = [
    // the tag is the whole bug: these three were devops through 'cloud' / 'platform' / 'infrastructure'
    ["Security Officer", ["Cloud"]],
    ["Security Officer", []],
    ["Armed Security Professional (School)", ["Platform"]],
    ["Unarmed Security Professional (Flex Officer)", ["Platform"]],
    ["Unarmed Security Site Lead", ["Infrastructure"]],
    ["Armed Security- Gatehouse", ["Cloud"]],
    ["Unarmed Security Walking Patrol", []],
    ["Door Supervisor", []],
    ["Security Guard - Full time - ADESA Franklin", []],
  ];

  for (const [title, tags] of guards) {
    it(`${title} is not devops${tags.length ? ` (tags: ${tags.join(", ")})` : ""}`, () => {
      expect(detectCategory(title, tags)).not.toBe("devops");
    });
  }

  it("loss prevention is not devops either", () => {
    // It lands in logistics today, which is defensible for a warehouse LP role; the point is that it is not devops.
    expect(detectCategory("Loss Prevention Officer", [])).not.toBe("devops");
    expect(detectCategory("Loss Prevention Officer", ["Cloud"])).not.toBe("devops");
  });
});

describe("information security is not devops either", () => {
  // Owner's call, 12 Dec: an ISSO does policy, audit and compliance work and devops is engineering, so an infosec
  // title stays in 'other' until the taxonomy has a security slug. 'other' is unfindable and honest; devops is
  // findable and wrong. Both with tags and without: the answer must not depend on what a source tagged the row.
  const infosecOther: Array<[string, string[]]> = [
    ["Information Systems Security Officer (ISSO)", ["Cloud"]],
    ["Information Systems Security Officer", []],
    ["Chief Information Security Officer (CISO)", ["Cloud"]],
    ["Chief Information Security Officer", []],
    ["Information Security Manager", ["Cloud"]],
    ["Senior Information Security Professional (f/m/d) (hybrid)", ["Cloud"]],
    ["Mid-Level Information Systems Security Officer", []],
  ];

  for (const [title, tags] of infosecOther) {
    it(`${title} is other${tags.length ? ` (tags: ${tags.join(", ")})` : " (no tags)"}`, () => {
      expect(detectCategory(title, tags)).toBe("other");
    });
  }
});

describe("the devops branch stops reading words instead of roles", () => {
  // "St. Cloud" is a city in Minnesota. The devops branch matched the word 'cloud' inside it, so a home-health
  // Physical Therapist was filed as a DevOps engineer. 'cloud', 'platform' and 'infrastructure' now need an
  // engineering role next to them; 'devops' and 'sre' are unambiguous and stay ungated.
  it("a city called Cloud is not a cloud role", () => {
    expect(detectCategory("St. Cloud Physical Therapist Home Health FT", [])).toBe("healthcare");
  });

  it("physical security is guard work, not devops and not data", () => {
    expect(detectCategory("Physical Security Manager", [])).toBe("other");
    expect(detectCategory("Physical Security Technology Manager", [])).toBe("other");
    // the data branch matched 'data ' inside 'Data Center'
    expect(detectCategory("Data Center Physical Security Lead (Atlanta, GA)", [])).toBe("other");
  });

  it("real cloud and platform roles keep devops", () => {
    expect(detectCategory("Cloud Security Engineer", ["Cloud"])).toBe("devops");
    expect(detectCategory("Cloud Infrastructure Security Engineer", ["Cloud"])).toBe("devops");
    expect(detectCategory("Platform Engineer", [])).toBe("devops");
    expect(detectCategory("Infrastructure Engineer", [])).toBe("devops");
    expect(detectCategory("Manager, Cloud Infrastructure", [])).toBe("devops");
    expect(detectCategory("Kubernetes Platform Administrator", [])).toBe("devops");
  });
});

describe("security engineering stays devops", () => {
  const infosec: Array<[string, string[]]> = [
    ["Security Engineer II", ["Cloud"]],
    ["Security Testing Engineer, US Amazon Dedicated Cloud Security", ["Cloud"]],
    ["Senior Data Loss Prevention (DLP)/Cloud Access Security Broker (CASB) Engineer", ["Cloud"]],
    ["Cloud Infrastructure Security Engineer", ["Cloud"]],
    ["Security Engineer II", []],
    ["Senior Security Engineer, Detection & Response", ["Cloud"]],
    // "Security Professional" is a guard title; a red-team role is not, and the difference is the word before it.
    ["Senior Offensive Security Professional / Red Teamer (CCRTS, CCRTM, CCT-APP) - UK/Spain", ["Cloud"]],
    // No guard noun in these: they read as infosec, and devops is a better answer for them than 'other'.
    ["Security Specialist", ["Cloud"]],
    ["Security Representative", ["Cloud"]],
    ["Security Manager", ["Cloud"]],
  ];

  for (const [title, tags] of infosec) {
    it(`${title} keeps devops`, () => {
      expect(detectCategory(title, tags)).toBe("devops");
    });
  }
});
