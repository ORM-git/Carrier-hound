import { describe, expect, it, vi } from "vitest";
import { buildSourceHealthMail, sendSourceHealthAlert, sourceHealthRecipient } from "../observability/sourceHealthEmail";

const ENV = { APPS_SCRIPT_MAIL_URL: "https://x.example/exec", APPS_SCRIPT_MAIL_SECRET: "s", SOURCE_HEALTH_ALERT_EMAIL: "owner@example.com" };
const ALERT = { kind: "degraded" as const, summary: "stale: lever (last success 2026-12-05T00:00:00Z)", at: "2026-12-06T04:30:00.000Z", runUrl: "https://github.com/o/r/actions/runs/1" };

describe("source health email", () => {
  it("recipient: alert address first, then early-access notify, validated", () => {
    expect(sourceHealthRecipient({ SOURCE_HEALTH_ALERT_EMAIL: "a@b.co", EARLY_ACCESS_NOTIFY_EMAIL: "c@d.co" })).toBe("a@b.co");
    expect(sourceHealthRecipient({ EARLY_ACCESS_NOTIFY_EMAIL: "c@d.co" })).toBe("c@d.co");
    expect(sourceHealthRecipient({ SOURCE_HEALTH_ALERT_EMAIL: "a@b.co, evil@x.co" })).toBeNull();
    expect(sourceHealthRecipient({})).toBeNull();
  });
  it("one dedupe key per kind per day, subject names the state", () => {
    const m = buildSourceHealthMail(ALERT, "owner@example.com");
    expect(m.dedupeKey).toBe("source-health-degraded-2026-12-06");
    expect(m.subject).toContain("DEGRADED");
    expect(buildSourceHealthMail({ ...ALERT, kind: "unavailable" }, "o@e.co").subject).toContain("unavailable");
    expect(m.textBody).toContain("stale: lever");
    expect(m.textBody).toContain("actions/runs/1");
  });
  it("sends through the injected dispatcher once", async () => {
    const dispatch = vi.fn().mockResolvedValue({ ok: true, reply: "ok" });
    expect(await sendSourceHealthAlert(ALERT, ENV, dispatch)).toEqual({ sent: true, reason: "sent" });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0].payload.to).toBe("owner@example.com");
  });
  it("not configured: no mail, no throw", async () => {
    const dispatch = vi.fn();
    expect(await sendSourceHealthAlert(ALERT, { ...ENV, APPS_SCRIPT_MAIL_URL: "" }, dispatch)).toEqual({ sent: false, reason: "not_configured" });
    expect(await sendSourceHealthAlert(ALERT, { ...ENV, SOURCE_HEALTH_ALERT_EMAIL: "" }, dispatch)).toEqual({ sent: false, reason: "no_recipient" });
    expect(dispatch).not.toHaveBeenCalled();
  });
  it("dispatch failure or throw is reported, not thrown", async () => {
    expect((await sendSourceHealthAlert(ALERT, ENV, async () => ({ ok: false, reply: "busy" }))).reason).toBe("dispatch_failed");
    expect((await sendSourceHealthAlert(ALERT, ENV, async () => { throw new Error("x"); })).reason).toBe("dispatch_failed");
  });
  it("an 'already' reply counts as delivered", async () => {
    expect((await sendSourceHealthAlert(ALERT, ENV, async () => ({ ok: false, reply: "already" }))).sent).toBe(true);
  });
});
