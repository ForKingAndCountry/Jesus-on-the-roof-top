import { getEnv } from '@/lib/env';
import { AppError } from '@/lib/errors';

/**
 * Sending email (invitations, password resets) through Resend's REST API with fetch: one POST,
 * so the `resend` package isn't needed.
 *
 * Without RESEND_API_KEY / EMAIL_FROM:
 * - development and tests: the message is written to the server console instead (so invites can
 *   be tried locally); the links in it are real, so treat that console as private;
 * - production: sending fails with 503 EMAIL_NOT_CONFIGURED.
 */
export type EmailMessage = { to: string; subject: string; html: string; text: string };

export interface Mailer {
  /** Resolves when the provider accepted the message; throws otherwise. */
  send(message: EmailMessage, idempotencyKey?: string): Promise<void>;
}

export const RESEND_ENDPOINT = 'https://api.resend.com/emails';

export function createResendMailer(
  opts: { apiKey: string; from: string },
  fetchImpl: typeof fetch = fetch,
): Mailer {
  return {
    async send(message, idempotencyKey) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${opts.apiKey}`,
        'Content-Type': 'application/json',
      };
      if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
      const res = await fetchImpl(RESEND_ENDPOINT, {
        method: 'POST',
        headers,
        body: JSON.stringify({ from: opts.from, to: [message.to], ...pick(message) }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        // Resend's error body names the problem (e.g. unverified domain); never the API key.
        const detail = await res.text().catch(() => '');
        throw new Error(`Resend refused the email (${res.status}): ${detail.slice(0, 300)}`);
      }
    },
  };
}

const pick = ({ subject, html, text }: EmailMessage) => ({ subject, html, text });

export const consoleMailer: Mailer = {
  async send(message) {
    console.info(
      `[email] RESEND_API_KEY not set; not sent. To: ${message.to}\nSubject: ${message.subject}\n\n${message.text}`,
    );
  },
};

export function getMailer(): Mailer {
  const env = getEnv();
  if (env.RESEND_API_KEY && env.EMAIL_FROM) {
    return createResendMailer({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM });
  }
  if (env.NODE_ENV === 'production') {
    return {
      async send() {
        throw new AppError(
          'EMAIL_NOT_CONFIGURED',
          'Email sending is not set up (RESEND_API_KEY, EMAIL_FROM).',
          503,
        );
      },
    };
  }
  return consoleMailer;
}
