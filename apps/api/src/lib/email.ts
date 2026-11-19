import type { FastifyBaseLogger } from "fastify";
import nodemailer, { type Transporter } from "nodemailer";
import type { Env } from "../config/env";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}
export interface EmailSender {
  /** Must never throw into request handling: callers do not wait on delivery. */
  send(message: EmailMessage): Promise<void>;
}

/** Collects messages in memory. Tests read `outbox`. */
export class MemoryEmailSender implements EmailSender {
  readonly outbox: EmailMessage[] = [];
  async send(message: EmailMessage): Promise<void> {
    this.outbox.push(message);
  }
  last(to: string): EmailMessage | undefined {
    return [...this.outbox].reverse().find((m) => m.to === to);
  }
}

/** DEVELOPMENT ONLY: prints the message, including secret links, to the server log. */
class LogEmailSender implements EmailSender {
  constructor(private readonly log: FastifyBaseLogger) {}
  async send(m: EmailMessage): Promise<void> {
    this.log.warn(
      `\n──── DEV EMAIL (not sent) ────\nTo: ${m.to}\nSubject: ${m.subject}\n\n${m.text}\n──────────────────────────────`,
    );
  }
}

class SmtpEmailSender implements EmailSender {
  private readonly transport: Transporter;
  constructor(
    url: string,
    private readonly from: string,
    private readonly log: FastifyBaseLogger,
  ) {
    this.transport = nodemailer.createTransport(url);
  }
  async send(m: EmailMessage): Promise<void> {
    try {
      await this.transport.sendMail({
        from: this.from,
        to: m.to,
        subject: m.subject,
        text: m.text,
      });
    } catch (err) {
      // Delivery problems are logged without the message body (it contains secret links).
      this.log.error({ err: (err as Error).message, subject: m.subject }, "email delivery failed");
    }
  }
}

export function createEmailSender(env: Env, log: FastifyBaseLogger): EmailSender {
  if (env.EMAIL_TRANSPORT === "memory") return new MemoryEmailSender();
  if (env.EMAIL_TRANSPORT === "smtp" && env.SMTP_URL)
    return new SmtpEmailSender(env.SMTP_URL, env.EMAIL_FROM, log);
  return new LogEmailSender(log);
}

/** Plain-text templates. English only for now; localisation arrives with the i18n milestone. */
export const templates = {
  verify: (link: string): Omit<EmailMessage, "to"> => ({
    subject: "Confirm your VEYA email",
    text: `Welcome to VEYA.\n\nConfirm your email address to finish setting up your account:\n${link}\n\nThis link works once and expires in 24 hours. If you didn't create a VEYA account, you can ignore this message.`,
  }),
  alreadyRegistered: (loginLink: string, resetLink: string): Omit<EmailMessage, "to"> => ({
    subject: "Someone tried to create a VEYA account with this email",
    text: `Someone tried to sign up for VEYA using this email address, but you already have an account.\n\nSign in: ${loginLink}\nForgot your password: ${resetLink}\n\nIf this wasn't you, you can ignore this message. Your account is safe.`,
  }),
  reset: (link: string): Omit<EmailMessage, "to"> => ({
    subject: "Reset your VEYA password",
    text: `We received a request to reset your VEYA password:\n${link}\n\nThis link works once and expires in 1 hour. If you didn't ask for this, ignore this message; your password hasn't changed.`,
  }),
  passwordChanged: (): Omit<EmailMessage, "to"> => ({
    subject: "Your VEYA password was changed",
    text: "Your VEYA password was just changed and you were signed out of your other devices.\n\nIf this wasn't you, reset your password immediately from the sign-in page.",
  }),
  emailChange: (link: string): Omit<EmailMessage, "to"> => ({
    subject: "Confirm your new VEYA email",
    text: `Confirm this address as your new VEYA email:\n${link}\n\nThis link works once and expires in 24 hours. If you didn't ask for this, ignore this message.`,
  }),
  emailChangeNotice: (): Omit<EmailMessage, "to"> => ({
    subject: "A change of your VEYA email was requested",
    text: "Someone asked to change the email on your VEYA account. Nothing changes until the new address is confirmed.\n\nIf this wasn't you, change your password now.",
  }),
  emailChanged: (): Omit<EmailMessage, "to"> => ({
    subject: "Your VEYA email was changed",
    text: "The email address on your VEYA account was changed. If this wasn't you, contact support immediately.",
  }),
  deletionScheduled: (days: number): Omit<EmailMessage, "to"> => ({
    subject: "Your VEYA account is scheduled for deletion",
    text: `Your account has been hidden and will be permanently deleted in ${days} days.\n\nChanged your mind? Sign in any time before then and choose "Keep my account".`,
  }),
};
