import nodemailer from "nodemailer";

/**
 * Instance SMTP settings. The auth service reads the same variables as the Rust server
 * (crates/server/src/config.rs), so one SMTP block in the environment serves both: status page
 * subscriber mail there, account verification mail here.
 */
export interface SmtpSettings {
  host: string;
  port: number;
  from: string;
  username?: string;
  password?: string;
}

function nonEmpty(value: string | undefined): string | undefined {
  const v = value?.trim();
  return v ? v : undefined;
}

/** Configured means host and sender are set, like the server; port defaults to 587. */
export function smtpSettingsFromEnv(env: NodeJS.ProcessEnv): SmtpSettings | null {
  const host = nonEmpty(env.SMTP_HOST);
  const from = nonEmpty(env.SMTP_FROM);
  if (!host || !from) {
    return null;
  }
  const parsedPort = Number(env.SMTP_PORT);
  const port =
    Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 587;
  return {
    host,
    port,
    from,
    username: nonEmpty(env.SMTP_USERNAME),
    password: nonEmpty(env.SMTP_PASSWORD),
  };
}

export const smtp = smtpSettingsFromEnv(process.env);

// Bounds every stage of a delivery so a hung or black-holed SMTP server releases the socket
// instead of piling up connections; mail is sent off the request path, so these do not delay
// responses.
const SMTP_TIMEOUTS = {
  dnsTimeout: 10_000,
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 30_000,
};

// Port 465 is implicit TLS; every other port must upgrade with STARTTLS, matching the server's
// mailer (notify.rs), so credentials and links never cross the network in clear text.
const transport = smtp
  ? nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.port === 465,
      requireTLS: smtp.port !== 465,
      auth:
        smtp.username && smtp.password
          ? { user: smtp.username, pass: smtp.password }
          : undefined,
      ...SMTP_TIMEOUTS,
    })
  : null;

/** A failure description safe for logs: no credentials, even if a server echoes them back. */
function describeMailError(err: unknown): string {
  const e = err as { code?: unknown; responseCode?: unknown; command?: unknown; message?: unknown };
  let message = typeof e?.message === "string" ? e.message : String(err);
  for (const secret of [smtp?.password, smtp?.username]) {
    if (secret) {
      message = message.split(secret).join("[redacted]");
    }
  }
  const parts = [
    typeof e?.code === "string" ? `code=${e.code}` : null,
    typeof e?.responseCode === "number" ? `smtp=${e.responseCode}` : null,
    typeof e?.command === "string" && !/^AUTH/i.test(e.command) ? `command=${e.command}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? `${message} (${parts.join(", ")})` : message;
}

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

/**
 * Queues a message and returns at once. Failures are logged, not returned: callers are auth
 * endpoints where a slow or failing mail server must neither hold the request nor reveal
 * whether an address has an account.
 */
export function sendMailInBackground(mail: OutgoingMail, purpose: string): void {
  if (!transport || !smtp) {
    console.error(`[uptime-auth] Cannot send ${purpose} email: SMTP is not configured.`);
    return;
  }
  transport
    .sendMail({ from: smtp.from, ...mail })
    .catch((err: unknown) => {
      console.error(
        `[uptime-auth] Failed to send ${purpose} email via ${smtp.host}:${smtp.port}: ${describeMailError(err)}`,
      );
    });
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * The account verification message: plain text plus a minimal HTML part with the same link.
 * The display name is left out on purpose: anyone can sign up with someone else's address, and
 * a chosen name would let them put their own text into a mail sent from this instance.
 */
export function verificationMail(params: {
  to: string;
  url: string;
  appName: string;
  expiresInMinutes: number;
}): OutgoingMail {
  const text = [
    "Hi,",
    "",
    `Confirm your email address for ${params.appName} by opening this link:`,
    "",
    params.url,
    "",
    `The link expires in ${params.expiresInMinutes} minutes. If you did not create an account, you can ignore this email.`,
  ].join("\n");
  const html = [
    `<p>Hi,</p>`,
    `<p>Confirm your email address for ${escapeHtml(params.appName)}:</p>`,
    `<p><a href="${escapeHtml(params.url)}">Verify email address</a></p>`,
    `<p>Or paste this link into your browser:<br>${escapeHtml(params.url)}</p>`,
    `<p>The link expires in ${params.expiresInMinutes} minutes. If you did not create an account, you can ignore this email.</p>`,
  ].join("\n");
  return {
    to: params.to,
    subject: `Verify your email address for ${params.appName}`,
    text,
    html,
  };
}

/**
 * The password reset message. Like the verification mail it leaves out the display name, which
 * whoever registered the address chose.
 */
export function passwordResetMail(params: {
  to: string;
  url: string;
  appName: string;
  expiresInMinutes: number;
}): OutgoingMail {
  const closing = `The link works once and expires in ${params.expiresInMinutes} minutes. If you did not ask to reset your password, ignore this email; your password stays the same.`;
  const text = [
    "Hi,",
    "",
    `Someone asked to reset the password of your ${params.appName} account. To choose a new password, open this link:`,
    "",
    params.url,
    "",
    closing,
  ].join("\n");
  const html = [
    `<p>Hi,</p>`,
    `<p>Someone asked to reset the password of your ${escapeHtml(params.appName)} account.</p>`,
    `<p><a href="${escapeHtml(params.url)}">Choose a new password</a></p>`,
    `<p>Or paste this link into your browser:<br>${escapeHtml(params.url)}</p>`,
    `<p>${escapeHtml(closing)}</p>`,
  ].join("\n");
  return {
    to: params.to,
    subject: `Reset your ${params.appName} password`,
    text,
    html,
  };
}

/** Sent after a reset, so the owner hears about a reset they did not make. */
export function passwordChangedMail(params: { to: string; appName: string }): OutgoingMail {
  const body = `The password of your ${params.appName} account was just changed with a reset link, and every session was signed out. If this was not you, reset your password again and contact your administrator.`;
  return {
    to: params.to,
    subject: `Your ${params.appName} password was changed`,
    text: ["Hi,", "", body].join("\n"),
    html: [`<p>Hi,</p>`, `<p>${escapeHtml(body)}</p>`].join("\n"),
  };
}
