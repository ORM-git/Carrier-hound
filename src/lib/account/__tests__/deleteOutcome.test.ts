import { describe, expect, it } from "vitest";
import {
  DELETION_UNCONFIRMED_MESSAGE,
  interpretDeletionAnswer,
  interpretDeletionError,
} from "../deleteOutcome";

/**
 * The three outcomes of an account deletion, asserted separately. The timeout branch is the one that matters: its whole
 * job is to tell someone whether their account still exists, and it must never read as a failure or as a success.
 */
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const status = (code: number, body: unknown) => new Response(JSON.stringify(body), { status: code });

describe("a deletion the server answered", () => {
  it("is deleted only on an ok answer that says success", () => {
    expect(interpretDeletionAnswer(ok({ success: true }), { success: true })).toEqual({ kind: "deleted" });
  });

  it("is a failure when the server refuses, carrying the server's own reason", () => {
    const body = { error: "You must be signed in to delete your account." };
    expect(interpretDeletionAnswer(status(401, body), body)).toEqual({
      kind: "failed",
      message: "You must be signed in to delete your account.",
    });
  });

  it("is a failure on a 200 that does not confirm it - ok is not the same as done", () => {
    const body = { success: false };
    expect(interpretDeletionAnswer(ok(body), body).kind).toBe("failed");
  });

  it("is a failure with a generic sentence when the body says nothing usable", () => {
    const outcome = interpretDeletionAnswer(status(500, {}), null);
    expect(outcome.kind).toBe("failed");
    expect(outcome.kind === "failed" && outcome.message).toContain("unexpected error");
  });
});

describe("a deletion that never answered", () => {
  it("is unconfirmed, with the sentence the reader sees", () => {
    const outcome = interpretDeletionError(new Error("Account deletion did not answer within 8000ms"));
    expect(outcome).toEqual({ kind: "unconfirmed", message: DELETION_UNCONFIRMED_MESSAGE });
    expect(DELETION_UNCONFIRMED_MESSAGE).toContain("If your account is gone, signing in again will say so");
  });

  it("is a failure, not unconfirmed, when the call failed outright", () => {
    // A network refusal is not a timeout: the request never reached the server, so nothing was deleted.
    expect(interpretDeletionError(new Error("Failed to fetch")).kind).toBe("failed");
  });

  it("is a failure when the error carries no message at all", () => {
    expect(interpretDeletionError(undefined).kind).toBe("failed");
  });
});
