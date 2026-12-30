// @vitest-environment node
//
// One in-flight profile read used to be shared with every caller (30 Dec 2026).
//
// `getCandidateProfile` coalesced concurrent calls into one promise without asking whose it was, so on a shared browser
// - a cyber cafe, a college lab, a friend's laptop - a second account reading at the same moment received the first
// account's profile: their name and whatever else the profile carries, for as long as the read took (up to the 4 s
// timeout). Same family as the completion cookie: a browser-scoped cache standing in for an account-scoped answer.
//
// The cell is the request count, not the returned object: before the fix the second account's read was never issued at
// all, and a cell that compared two returned profiles would pass on a mapping that dropped the field it compared.
import { describe, expect, it } from "vitest";
import { getCandidateProfile } from "@/lib/resume/storage";

function countingClient(userId: string) {
  const calls: string[] = [];
  const client = {
    from: () => ({
      select: () => ({
        eq: (_column: string, value: string) => ({
          maybeSingle: () => {
            calls.push(value);
            return new Promise((resolve) => {
              setTimeout(
                () =>
                  resolve({
                    data: {
                      user_id: userId,
                      name: `Reader ${userId}`,
                      skills: ["sql"],
                      confirmed_at: "2026-12-20T00:00:00Z",
                    },
                    error: null,
                  }),
                40
              );
            });
          },
        }),
      }),
    }),
  };
  return { client, calls };
}

describe("a profile read belongs to the account that asked for it", () => {
  it("does not serve one account's in-flight read to another account", async () => {
    const a = countingClient("user-a");
    const b = countingClient("user-b");

    const [profileA, profileB] = await Promise.all([
      getCandidateProfile("user-a", a.client),
      getCandidateProfile("user-b", b.client),
    ]);

    // The defect: before the fix, b.client was never asked, and profileB was profileA.
    expect(a.calls).toEqual(["user-a"]);
    expect(b.calls).toEqual(["user-b"]);
    expect(profileA).not.toBe(profileB);
  });

  it("still coalesces two concurrent reads for the SAME account", async () => {
    const a = countingClient("user-c");
    const [first, second] = await Promise.all([
      getCandidateProfile("user-c", a.client),
      getCandidateProfile("user-c", a.client),
    ]);
    // One request, one answer: the coalescing this promise exists for is untouched.
    expect(a.calls).toEqual(["user-c"]);
    expect(first).toBe(second);
  });
});
