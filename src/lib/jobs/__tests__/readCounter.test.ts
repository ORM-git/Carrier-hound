import { describe, expect, it } from "vitest";
import { countingClient, createReadCounter } from "../readCounter";
import { dbReadCountDesc } from "@/lib/observability/serverTiming";

/**
 * The counter has one job: count the queries a request issued, without changing what the client does. These cells pin
 * both halves, because a wrapper that quietly broke a Supabase method would turn a measurement into an outage.
 */
describe("the read counter", () => {
  it("counts every from() and nothing else", () => {
    const counter = createReadCounter();
    const client = { from: (table: string) => ({ table }), auth: { getUser: () => "user" }, rpc: () => "rpc" };
    const counted = countingClient(client, counter);
    expect(counter.reads).toBe(0);
    counted.from("jobs");
    counted.from("jobs_public");
    counted.from("user_preferences");
    expect(counter.reads).toBe(3);
    expect(dbReadCountDesc(counter.reads)).toBe("reads 3");
  });

  it("passes the table through and leaves the rest of the client intact", () => {
    const counter = createReadCounter();
    const client = { from: (table: string) => ({ table }), auth: { getUser: () => "user" }, rpc: () => "rpc" };
    const counted = countingClient(client, counter);
    expect(counted.from("jobs_public")).toEqual({ table: "jobs_public" });
    // Not counted: the counter is about queries, and an auth call is not one.
    expect(counted.auth.getUser()).toBe("user");
    expect(counted.rpc()).toBe("rpc");
    expect(counter.reads).toBe(1);
  });

  it("keeps a method's own `this`", () => {
    // Supabase's client methods are not guaranteed to survive a detached call, so the wrapper binds them.
    const counter = createReadCounter();
    const client = {
      base: "x",
      from: (_table: string) => null,
      describe(this: { base: string }) {
        return this.base;
      },
    };
    const counted = countingClient(client, counter);
    expect(counted.describe()).toBe("x");
  });

  it("counts builders the caller chains on, once each", () => {
    const counter = createReadCounter();
    const builder: any = { eq: () => builder, order: () => builder, then: (res: any) => Promise.resolve({ data: [] }).then(res) };
    // The parameter is typed even though the fake ignores it: an untyped `from` would make the two calls below
    // compile errors, and widening the fake is the honest fix - a cast here would hide the shape the cell is testing.
    const client = { from: (_table: string) => builder };
    const counted = countingClient(client, counter);
    void counted.from("jobs").eq("status", "active").order("posted_at");
    void counted.from("jobs").eq("status", "active");
    expect(counter.reads).toBe(2);
  });
});
