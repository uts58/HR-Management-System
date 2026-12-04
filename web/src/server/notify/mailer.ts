import "server-only";

import { createTransport } from "nodemailer";
import { env } from "@/env";

/** One plain-text message to one recipient. */
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

// Fail fast on a dead or slow server; the send never blocks a request anyway.
const CONNECTION_TIMEOUT_MS = 10_000;
const SOCKET_TIMEOUT_MS = 20_000;

interface SmtpSettings {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
  from: string;
}

/**
 * The validated SMTP settings, or null when mail is off. Fails closed on
 * unvalidated raw env (SKIP_ENV_VALIDATION at build time / in Vitest).
 */
export function smtpSettings(
  e: Partial<typeof env> = env,
): SmtpSettings | null {
  const { SMTP_HOST: host, SMTP_FROM: from, SMTP_PORT: port } = e;
  if (typeof host !== "string" || host === "") return null;
  if (typeof from !== "string" || from === "") return null;
  if (typeof port !== "number") return null;
  const secure =
    typeof e.SMTP_SECURE === "boolean" ? e.SMTP_SECURE : port === 465;
  return {
    host,
    port,
    secure,
    user: typeof e.SMTP_USER === "string" ? e.SMTP_USER : undefined,
    pass: typeof e.SMTP_PASS === "string" ? e.SMTP_PASS : undefined,
    from,
  };
}

function smtpMailer(s: SmtpSettings): Mailer {
  const transport = createTransport(
    {
      host: s.host,
      port: s.port,
      secure: s.secure,
      // On a non-TLS port, refuse to send credentials in clear text.
      requireTLS: !s.secure && s.user !== undefined,
      auth: s.user !== undefined ? { user: s.user, pass: s.pass } : undefined,
      connectionTimeout: CONNECTION_TIMEOUT_MS,
      greetingTimeout: CONNECTION_TIMEOUT_MS,
      socketTimeout: SOCKET_TIMEOUT_MS,
      logger: false,
      debug: false,
    },
    { from: s.from },
  );
  return {
    async send(m) {
      await transport.sendMail({ to: m.to, subject: m.subject, text: m.text });
    },
  };
}

let cached: Mailer | null | undefined;
let override: Mailer | null | undefined;

/** The configured mailer, or null when SMTP is not configured. */
export function getMailer(): Mailer | null {
  if (override !== undefined) return override;
  if (cached === undefined) {
    const s = smtpSettings();
    cached = s ? smtpMailer(s) : null;
  }
  return cached;
}

/** Tests only: replace the mailer (null = mail off; undefined = reset). */
export function setMailerForTesting(m: Mailer | null | undefined): void {
  override = m;
}
