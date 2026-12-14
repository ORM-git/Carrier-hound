/**
 * Which sign-in addresses are ours rather than a customer's: the server-side half of the internal-traffic marker
 * that src/lib/analytics/posthog.ts sets at identify.
 *
 * Why a list is needed at all
 * ---------------------------
 * The app identifies people to PostHog by Supabase user id, so no person record carries an `email` property. The
 * project's internal/test filter can therefore never recognise our team from an address; the one thing it can act
 * on is the `$internal_or_test_user` person property. Someone has to decide that property from the address at
 * sign-in, and this module holds the addresses it is decided against.
 *
 * Why digests, and what a digest is worth
 * --------------------------------------
 * This repository is public and the client bundle is served to every visitor, so neither carries an address in
 * plaintext. A digest is not secrecy: anyone who suspects an address can hash the candidate and confirm it. It
 * keeps the address itself out of the source and out of the bundle, and that is all it does.
 *
 * The domain list is readable on purpose: a domain is public, and an address on it is judged by its domain.
 *
 * Server-only. Importing this from a "use client" module would put the list in the bundle.
 */
// Two more domains are ours by construction and can hold no customer: example.org is IANA's reserved
// documentation domain (QA accounts are instinct.qa.<timestamp>@example.org, a fresh one per run) and
// mail.instinct.com is the mailbox our agents create test accounts on. Judging them by domain keeps the
// digest list from growing by one address per test run.
export const INTERNAL_EMAIL_DOMAINS: readonly string[] = [
  "careermonke.com",
  "example.org",
  "mail.instinct.com",
];

/**
 * SHA-256 of each internal address, trimmed and lowercased: the 23 addresses the PostHog project's internal/test
 * email filter lists (project 784100). Adding an address to that filter does not add it here - update both.
 */
export const INTERNAL_EMAIL_SHA256: readonly string[] = [
  "257b7dd7d2470238848cf32921d94331a57bd6400daa4e14cbf13613b701f78a",
  "3b35d4530331250edee4db909467456fa8a779e26db2b14df9a6ecd288bc51a3",
  "8ac73bb9d604dbbfbc8cf793e0001a0f0beceb9443c6c1241c8e437aa11828d4",
  "1c563d089f62224ff9f746e8fce83e6042318b32cba0fbbd9f30feec8ac214ec",
  "4c6cdd33f0e83ecea57d96dc809515264f8ff4ee31b5928b52ef1a9f100ff14f",
  "70001218aa74de4daf61fa58ff8c13a829708b345262433a064dc4b1b9121b1e",
  "d35720a874ef79c167d7a3ce9a8ffa0d0398738155e74a119f8580ab0b7bbbb8",
  "b210df754684cb7191e2c1cfb82ec2c3e7db721e7bf34c41b90da69cb3877e9f",
  "53ac39560df8205ce5da6102c6ccbb2b2c191b03dad331183693baa7f6423b6d",
  "58565aed4136566e85fe87176c587d07df4bbfe85113c10ea2822755e743d69b",
  "a12974e9206a22666d44eb0ecd2d4359d19fdb37cc2568eaee96659db1c60eea",
  "835ac0938d08068aefba2665a5f09a712a960cd2e7a8b99fdb9c2157e5a8fc4a",
  "2ff2f15732ffd35f4ef482aacbad09cba6a687e1e3fc843ac3c11bd8e1e961a1",
  "7593dbb36f696d7e01273e1c9c160eeeaf70795604c8c44bad9df4a68282cedc",
  "5631130e48a5e2dac978f6e39473b75308dae50a51f76a5cecdbdf22d07965ba",
  "a0d5dfe566db27e5739274dde4b8c1c30aa21c2bdbaf5396664223328d2cf536",
  "4f56db3dbb49b3822495c0ca04d469cbe8c290b2deb98c0c3df1ba7577dd7644",
  "eec2daaa919ee5950e57d152a7a31258e110a00dc1dde165360f3c2f3b1fdfd6",
  "42b90663bd9a17a2b7cee7789581387d78bea259d077ad4677a9664710d932c7",
  "4369ee72bc033a43b99d442ba87a761bf018d7132f02fcf13c27c3f986c62946",
  "aa6e3cb23b09dbcb56327df84439a618ce869c5563ee4291381a5619953a525d",
  "d3e3c5ded166227e59d37287d75086ea273b63cdd5e519b36ca40436552c861d",
  "004117086912a081ec4c789694b13d319fc7f668066a657ff21a71e610f5a66c",
];

async function sha256Hex(value: string): Promise<string | null> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}

/**
 * The rule itself, taking its lists as arguments so the tests can pin it without carrying a real address.
 * Anything that is not a plain address (no @, nothing before or after it) is not internal.
 */
export async function matchInternalEmail(
  email: string | null | undefined,
  domains: readonly string[],
  digests: readonly string[],
): Promise<boolean> {
  const value = (email || "").trim().toLowerCase();
  const at = value.lastIndexOf("@");
  if (at <= 0 || at === value.length - 1) return false;
  const domain = value.slice(at + 1);
  if (domains.some((d) => domain === d || domain.endsWith(`.${d}`))) return true;
  const digest = await sha256Hex(value);
  if (digest !== null && digests.includes(digest)) return true;
  // A plus-alias (name+tag@domain) is delivered to the same mailbox as name@domain, and our test accounts are
  // created that way one per QA run, so the alias is judged by the mailbox it reaches. A tag on an address that
  // is not ours stays not-ours.
  const plus = value.indexOf("+");
  if (plus > 0 && plus < at) {
    const aliasDigest = await sha256Hex(value.slice(0, plus) + value.slice(at));
    return aliasDigest !== null && digests.includes(aliasDigest);
  }
  return false;
}

/** True when this address is one of ours. An unavailable digest is false, never a guess. */
export async function isInternalEmail(email: string | null | undefined): Promise<boolean> {
  return matchInternalEmail(email, INTERNAL_EMAIL_DOMAINS, INTERNAL_EMAIL_SHA256);
}
