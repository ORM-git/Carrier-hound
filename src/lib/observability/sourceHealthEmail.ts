/**
 * Row 46: email delivery for the scheduled source-health gate. Pure message builder plus a sender that takes the
 * mail dispatcher as a parameter, so it is testable offline. The gate's exit codes do not change: the email is an
 * addition to the failing run (which also raises the GitHub issue and Sentry alert), never a replacement.
 *
 * Recipient: SOURCE_HEALTH_ALERT_EMAIL, else EARLY_ACCESS_NOTIFY_EMAIL (the existing owner notify address).
 * Transport: the existing Apps Script mail route (APPS_SCRIPT_MAIL_URL / APPS_SCRIPT_MAIL_SECRET). With any of
 * those missing, nothing is sent and the caller gets { sent:false, reason:"not_configured" } (owner step).
 */
export type SourceHealthAlertKind = "degraded" | "unavailable";

export interface SourceHealthAlert {
  kind: SourceHealthAlertKind;
  /** One line summary, already free of secrets (comes from evaluateSourceHealth/Freshness). */
  summary: string;
  runUrl?: string;
  at: string;
  /** Optional sub-alert label (e.g. "row82"). Keeps its own daily dedupe key so it never collides with the gate's. */
  topic?: string;
}

export interface SourceHealthMail {
  to: string;
  subject: string;
  textBody: string;
  kind: "source-health";
  dedupeKey: string;
}

export interface MailDispatch {
  (params: { url: string; secret: string; payload: Record<string, unknown> }): Promise<{ ok: boolean; reply: string }>;
}

export interface SourceHealthEmailEnv {
  APPS_SCRIPT_MAIL_URL?: string;
  APPS_SCRIPT_MAIL_SECRET?: string;
  SOURCE_HEALTH_ALERT_EMAIL?: string;
  EARLY_ACCESS_NOTIFY_EMAIL?: string;
}

export function sourceHealthRecipient(env: SourceHealthEmailEnv): string | null {
  const raw = (env.SOURCE_HEALTH_ALERT_EMAIL || env.EARLY_ACCESS_NOTIFY_EMAIL || "").trim();
  return /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(raw) ? raw : null;
}

export function buildSourceHealthMail(alert: SourceHealthAlert, to: string): SourceHealthMail {
  const day = alert.at.slice(0, 10);
  const label = (alert.topic ? `${alert.topic} ` : "") + (alert.kind === "degraded" ? "DEGRADED" : "evidence unavailable");
  const summary = alert.summary.replace(/[\r\n]+/g, " ").slice(0, 600);
  return {
    to,
    subject: `[CareerMonke] Source health ${label} (${day})`,
    textBody: [
      `Source health check: ${label}.`,
      "",
      summary,
      "",
      `Checked at: ${alert.at}`,
      alert.runUrl ? `Run: ${alert.runUrl}` : "",
      "",
      alert.kind === "degraded"
        ? "Ingestion evidence shows failures or stale sources. Check the ingest runs and the board health report."
        : "The check could not read enough ingest evidence to judge health. That is not a pass: check that ingest is writing ingest_runs.",
    ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n"),
    kind: "source-health",
    dedupeKey: `source-health-${alert.topic ? `${alert.topic}-` : ""}${alert.kind}-${day}`,
  };
}

export async function sendSourceHealthAlert(
  alert: SourceHealthAlert,
  env: SourceHealthEmailEnv,
  dispatch: MailDispatch,
): Promise<{ sent: boolean; reason: "sent" | "not_configured" | "no_recipient" | "dispatch_failed" }> {
  if (!env.APPS_SCRIPT_MAIL_URL || !env.APPS_SCRIPT_MAIL_SECRET) return { sent: false, reason: "not_configured" };
  const to = sourceHealthRecipient(env);
  if (!to) return { sent: false, reason: "no_recipient" };
  const mail = buildSourceHealthMail(alert, to);
  try {
    const r = await dispatch({
      url: env.APPS_SCRIPT_MAIL_URL,
      secret: env.APPS_SCRIPT_MAIL_SECRET,
      payload: { email: mail.to, to: mail.to, recipient: mail.to, kind: mail.kind, dedupeKey: mail.dedupeKey, subject: mail.subject, body: mail.textBody, textBody: mail.textBody },
    });
    return r.ok || r.reply === "already" ? { sent: true, reason: "sent" } : { sent: false, reason: "dispatch_failed" };
  } catch {
    return { sent: false, reason: "dispatch_failed" };
  }
}
