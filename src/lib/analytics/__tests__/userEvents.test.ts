// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const consent = vi.hoisted(() => ({ on: true }));
vi.mock("../cookieConsent", () => ({ readCookieConsent: () => consent.on }));
import { __resetUserEventsForTests, flushUserEvents, maybeTrackLogin, trackFeedImpression, trackUserEvent } from "../userEvents";

const J = "11111111-1111-4111-8111-111111111111";
const session = (extra: Record<string, unknown> = {}) =>
  localStorage.setItem("sb-x-auth-token", JSON.stringify({ user: { id: "u1", last_sign_in_at: "2026-12-02T09:00:00Z", app_metadata: { provider: "google" } }, access_token: "tok", expires_at: Date.now() / 1000 + 600, ...extra }));
const sent = () => (globalThis.fetch as any).mock.calls.flatMap((c: any[]) => JSON.parse(c[1].body).events);

describe("client user events", () => {
  beforeEach(() => { document.cookie.split(";").forEach((c) => { const k = c.split("=")[0].trim(); if (k) document.cookie = `${k}=; Max-Age=0; path=/`; }); localStorage.clear(); sessionStorage.clear(); __resetUserEventsForTests(); consent.on = true; globalThis.fetch = vi.fn(async () => new Response("{}")) as any; });
  afterEach(() => { vi.restoreAllMocks(); });

  it("sends nothing and queues nothing without consent", () => {
    consent.on = false; session();
    trackUserEvent("search", { query: "react" }); flushUserEvents();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("sends nothing without a signed-in session token (never anonymous)", () => {
    trackUserEvent("search", { query: "react" }); flushUserEvents();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
  it("sends batched events with the Bearer token when consent and a session exist", () => {
    session();
    trackUserEvent("search", { query: "react" }); flushUserEvents();
    const call = (globalThis.fetch as any).mock.calls[0];
    expect(call[0]).toBe("/api/events");
    expect(call[1].headers.Authorization).toBe("Bearer tok");
    expect(sent()[0]).toMatchObject({ type: "search", properties: { query: "react" } });
  });
  it("feed impressions carry job ids and filters; a changed filter and a new search add their own events", () => {
    session();
    trackFeedImpression({ source: "recommended", params: new URLSearchParams("page=1&pageSize=20&country=IN"), jobIds: [J], totalCount: 40 });
    trackFeedImpression({ source: "search", params: new URLSearchParams("q=react&page=1&pageSize=20&country=US"), jobIds: [J, J], totalCount: 2 });
    flushUserEvents();
    const ev = sent();
    expect(ev.filter((e: any) => e.type === "feed_impression").map((e: any) => e.properties.jobIds.length)).toEqual([1, 2]);
    expect(ev.find((e: any) => e.type === "filter_change").properties.filters).toEqual({ country: "US" });
    expect(ev.find((e: any) => e.type === "search").properties.query).toBe("react");
    expect(ev.filter((e: any) => e.type === "login")).toHaveLength(1);
  });
  it("login is reported once per sign-in time, again after a new sign-in", () => {
    session();
    maybeTrackLogin(); maybeTrackLogin(); flushUserEvents();
    expect(sent().filter((e: any) => e.type === "login")).toHaveLength(1);
    (globalThis.fetch as any).mockClear();
    session({ user: { id: "u1", last_sign_in_at: "2026-12-02T12:00:00Z" } });
    maybeTrackLogin(); flushUserEvents();
    expect(sent().filter((e: any) => e.type === "login")).toHaveLength(1);
  });
  it("cookie-only session (no sb-* in localStorage): flush still sends with the cookie token, and login is queued", () => {
    const sess = { user: { id: "u9", last_sign_in_at: "2026-12-06T05:00:00Z", app_metadata: { provider: "email" } }, access_token: "cookie-tok", expires_at: Date.now() / 1000 + 600 };
    const b64 = btoa(JSON.stringify(sess)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    document.cookie = `sb-ref-auth-token=base64-${b64}; path=/`;
    expect(Object.keys(localStorage).filter((k) => k.startsWith("sb-"))).toEqual([]);
    maybeTrackLogin();
    trackUserEvent("search", { query: "react" }); flushUserEvents();
    const call = (globalThis.fetch as any).mock.calls[0];
    expect(call[0]).toBe("/api/events");
    expect(call[1].headers.Authorization).toBe("Bearer cookie-tok");
    expect(sent().map((e: any) => e.type)).toEqual(["login", "search"]);
    document.cookie = "sb-ref-auth-token=; Max-Age=0; path=/";
  });
  it("clicks on a job link are captured through the delegated listener", () => {
    session();
    trackUserEvent("login", {}); // installs listeners
    const a = document.createElement("a");
    a.setAttribute("href", `/jobs?id=${J}`);
    const span = document.createElement("span");
    a.appendChild(span);
    document.body.replaceChildren(a);
    span.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    flushUserEvents();
    expect(sent().find((e: any) => e.type === "job_click").properties.jobId).toBe(J);
  });
});
